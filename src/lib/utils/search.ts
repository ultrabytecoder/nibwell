/**
 * Find & replace over a ProseMirror document.
 *
 * The pure core (`buildSearchRegex`, `findMatches`, `makeReplace*Tr`) is
 * unit-testable without a view. `searchPlugin` layers inline decorations
 * (`.search-match`, `.search-match-active`) and an active-match index on
 * top, and recomputes matches on any document change while a query is
 * active.
 *
 * Limitations (documented):
 * - matches are found within a single text node; a search term split by
 *   a mark or node boundary (e.g. `**bo**ld`) does not match `bold`
 * - replacement text is flattened (newlines → spaces); an inline
 *   replacement cannot create block nodes
 * - in regex mode `^`/`$` anchor to the individual text node, not to a
 *   line or paragraph
 * - whole-word mode uses `\b`, which is ASCII-only (no word boundaries
 *   inside CJK / Arabic / Thai runs)
 * - replacement backreferences (`$1`, `$&`, …) are NOT expanded — the
 *   replacement is inserted verbatim
 * - a zero-width regex (e.g. `a*`) matches between every character;
 *   replace-all with a non-empty replacement inserts text at every
 *   position (supported, but the result may be surprising)
 * - while a query is active, recompute on document change is throttled:
 *   a burst of keystrokes recomputes once per 50ms (flushed on a timer)
 */

import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";
import type { Mark, Node as PmNode } from "@tiptap/pm/model";
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";

/** Throttle for recompute-on-doc-change while a query is active. */
const RECOMPUTE_MS = 50;

export interface SearchOptions {
  query: string;
  caseSensitive: boolean;
  regex: boolean;
  wholeWord: boolean;
}

export interface SearchMatch {
  from: number;
  to: number;
  /** Marks of the text node containing the match (preserved on replace). */
  marks: Mark[];
}

export interface SearchState {
  opts: SearchOptions;
  matches: SearchMatch[];
  /** Index into `matches` of the active match, -1 when there are none. */
  active: number;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Build the per-node RegExp for a query. Returns null when the query is
 * empty or a user regex is invalid (the UI shows an error, never crashes).
 */
export function buildSearchRegex(opts: SearchOptions): RegExp | null {
  const q = opts.query;
  if (!q) return null;
  let pattern: string;
  if (opts.regex) {
    pattern = opts.wholeWord ? `\\b(?:${q})\\b` : q;
  } else {
    pattern = escapeRegExp(q);
    if (opts.wholeWord) pattern = `\\b(?:${pattern})\\b`;
  }
  try {
    return new RegExp(pattern, opts.caseSensitive ? "g" : "gi");
  } catch {
    return null; // invalid user regex
  }
}

/**
 * Find all matches in `doc`. Matches within a single text node only
 * (see module docs). Returned in document order.
 */
export function findMatches(doc: PmNode, opts: SearchOptions): SearchMatch[] {
  const re = buildSearchRegex(opts);
  if (!re) return [];
  const out: SearchMatch[] = [];
  // Absolute doc positions: the doc's first child starts at position 0
  // (its content at 1), so the fragment walk starts at 0.
  doc.nodesBetween(
    0,
    doc.content.size,
    (node, pos) => {
      if (!node.isText) return true;
      const text = node.text;
      if (!text) return true;
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) {
          // Zero-width match (e.g. regex `a*`): record it once and step on
          // to avoid an infinite exec loop.
          out.push({ from: pos + m.index, to: pos + m.index, marks: [...node.marks] });
          re.lastIndex = m.index + 1;
          continue;
        }
        out.push({
          from: pos + m.index,
          to: pos + m.index + m[0].length,
          marks: [...node.marks],
        });
        if (re.lastIndex === m.index) re.lastIndex = m.index + 1; // safety
      }
      return true;
    },
    0,
  );
  return out;
}

/** Replacement text is flattened: newlines become spaces (inline replace). */
export function normalizeReplacement(replacement: string): string {
  return replacement.replace(/[\r\n]+/g, " ");
}

function applyReplacement(tr: Transaction, doc: PmNode, m: SearchMatch, replacement: string): void {
  const text = normalizeReplacement(replacement);
  if (text) {
    // `Text` is not a public prosemirror-model export; create through the
    // schema factory, preserving the match's marks.
    tr.replaceWith(m.from, m.to, doc.type.schema.text(text, m.marks));
  } else {
    tr.delete(m.from, m.to);
  }
}

/** A transaction (from `state`) that replaces one match. */
export function makeReplaceTr(
  state: EditorState,
  match: SearchMatch,
  replacement: string,
): Transaction {
  const tr = state.tr;
  applyReplacement(tr, state.doc, match, replacement);
  return tr;
}

/**
 * A transaction (from `state`) that replaces all matches. Applied from
 * last to first so earlier positions stay valid when the replacement
 * changes length.
 */
export function makeReplaceAllTr(
  state: EditorState,
  matches: SearchMatch[],
  replacement: string,
): Transaction {
  const tr = state.tr;
  for (let i = matches.length - 1; i >= 0; i--) {
    applyReplacement(tr, state.doc, matches[i], replacement);
  }
  return tr;
}

// ---------------------------------------------------------------------------
// Plugin glue (decorations + active index)
// ---------------------------------------------------------------------------

export const searchKey = new PluginKey<SearchState>("nibwellSearch");

export const EMPTY_SEARCH: SearchState = {
  opts: { query: "", caseSensitive: false, regex: false, wholeWord: false },
  matches: [],
  active: -1,
};

function makeDecorations(doc: PmNode, s: SearchState): DecorationSet {
  if (s.matches.length === 0) return DecorationSet.empty;
  const decos = s.matches.map((m, i) =>
    Decoration.inline(m.from, m.to, {
      class: i === s.active ? "search-match search-match-active" : "search-match",
    }),
  );
  return DecorationSet.create(doc, decos);
}

/** ProseMirror plugin with match decorations; register in createExtensions. */
export function searchPlugin(): Plugin<SearchState> {
  // Per-plugin (per-editor) scratch for the throttled recompute.
  let view: EditorView | null = null;
  let recomputeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRecomputeAt = 0;

  /** Flush a deferred recompute (timer fires after a burst of keystrokes). */
  function flushRecompute(): void {
    if (!view || view.isDestroyed) return;
    const s = searchKey.getState(view.state) ?? EMPTY_SEARCH;
    if (!s.opts.query) return;
    const matches = findMatches(view.state.doc, s.opts);
    const active = matches.length ? Math.min(s.active < 0 ? 0 : s.active, matches.length - 1) : -1;
    lastRecomputeAt = Date.now();
    view.dispatch(view.state.tr.setMeta(searchKey, { opts: s.opts, matches, active }));
  }

  return new Plugin<SearchState>({
    key: searchKey,
    view: () => ({
      update(v: EditorView) {
        view = v;
      },
      destroy() {
        view = null;
        if (recomputeTimer) {
          clearTimeout(recomputeTimer);
          recomputeTimer = null;
        }
      },
    }),
    state: {
      init: () => EMPTY_SEARCH,
      apply(tr, prev, _oldState, newState) {
        const meta = tr.getMeta(searchKey) as SearchState | undefined;
        if (meta) return meta;
        // Any other doc change (typing, undo, setContent): recompute matches
        // while a query is active, clamping the active index. Throttled — a
        // burst of keystrokes recomputes at most once per RECOMPUTE_MS, the
        // remainder flushed on a timer (keeps typing fast in large docs).
        if (tr.docChanged && prev.opts.query) {
          const now = Date.now();
          if (view && now - lastRecomputeAt < RECOMPUTE_MS) {
            if (!recomputeTimer) {
              recomputeTimer = setTimeout(() => {
                recomputeTimer = null;
                flushRecompute();
              }, RECOMPUTE_MS);
            }
            return prev;
          }
          const matches = findMatches(newState.doc, prev.opts);
          const active = matches.length
            ? Math.min(prev.active < 0 ? 0 : prev.active, matches.length - 1)
            : -1;
          lastRecomputeAt = now;
          return { ...prev, matches, active };
        }
        return prev;
      },
    },
    props: {
      decorations(state: EditorState) {
        const s = searchKey.getState(state) ?? EMPTY_SEARCH;
        return makeDecorations(state.doc, s);
      },
    },
  });
}

/**
 * TipTap wrapper around `searchPlugin` — raw ProseMirror plugins must be
 * attached through an Extension (same pattern as math/image-local).
 */
export function searchExtension(): Extension {
  return Extension.create({
    name: "nibwellSearch",
    addProseMirrorPlugins() {
      return [searchPlugin()];
    },
  });
}

export function getSearchState(editor: Editor): SearchState {
  return searchKey.getState(editor.view.state) ?? EMPTY_SEARCH;
}

/** Set (or update) the active query / options; re-computes matches. */
export function setSearch(editor: Editor, opts: Partial<SearchOptions>): void {
  const prev = getSearchState(editor);
  const nextOpts: SearchOptions = { ...prev.opts, ...opts };
  const matches = findMatches(editor.view.state.doc, nextOpts);
  editor.view.dispatch(
    editor.view.state.tr.setMeta(searchKey, {
      opts: nextOpts,
      matches,
      active: matches.length ? 0 : -1,
    }),
  );
}

/** Move to the next/previous match (wraps), selecting + scrolling to it. */
export function moveActive(editor: Editor, dir: 1 | -1): void {
  const s = getSearchState(editor);
  if (s.matches.length === 0) return;
  const n = s.matches.length;
  const active = (((s.active + dir) % n) + n) % n;
  const m = s.matches[active];
  const tr = editor.view.state.tr
    .setMeta(searchKey, { opts: s.opts, matches: s.matches, active })
    .setSelection(TextSelection.create(editor.view.state.doc, m.from, m.to))
    .scrollIntoView();
  editor.view.dispatch(tr);
}

/** Replace the active match; the pointer then lands on the following match. */
export function replaceCurrent(editor: Editor, replacement: string): void {
  const s = getSearchState(editor);
  if (s.active < 0 || s.active >= s.matches.length) return;
  const tr = makeReplaceTr(editor.view.state, s.matches[s.active], replacement);
  // Compute the resulting matches on the transaction's new doc and ship
  // them in the SAME transaction: one dispatch, no double recompute (the
  // plugin's apply returns meta verbatim), and the pointer is correct even
  // if the doc-change recompute is throttled.
  const matches = findMatches(tr.doc, s.opts);
  tr.setMeta(searchKey, {
    opts: s.opts,
    matches,
    active: matches.length ? Math.min(s.active, matches.length - 1) : -1,
  });
  editor.view.dispatch(tr);
}

/** Replace all matches; the pointer lands on the first remaining match. */
export function replaceAll(editor: Editor, replacement: string): void {
  const s = getSearchState(editor);
  if (s.matches.length === 0) return;
  const tr = makeReplaceAllTr(editor.view.state, s.matches, replacement);
  const matches = findMatches(tr.doc, s.opts);
  tr.setMeta(searchKey, {
    opts: s.opts,
    matches,
    active: matches.length ? 0 : -1,
  });
  editor.view.dispatch(tr);
}
