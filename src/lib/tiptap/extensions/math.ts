/**
 * KaTeX math nodes: `MathInline` ($...$) and `MathDisplay` ($$...$$).
 *
 * Parsing is hooked into the tiptap-markdown pipeline via markdown-it rules
 * (registered through the extension's `markdown.parse.setup`); serialization
 * via the extension's `markdown.serialize`. Rendering is done with KaTeX in
 * node views, so the document always stores plain LaTeX.
 */

import { Node, Extension } from "@tiptap/core";
import type { CommandProps } from "@tiptap/core";
import type { MarkdownIt, StateBlock, StateInline, Token } from "markdown-it";
import type { MarkdownSerializerState } from "prosemirror-markdown";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Node as PmNode } from "@tiptap/pm/model";
import katex from "katex";
import "katex/dist/katex.min.css";

import { escapeAttr, escapeHtml } from "../utils/escape";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    mathInline: {
      /** Insert an inline math node with the given LaTeX. */
      insertMathInline: (latex?: string) => ReturnType;
    };
    mathDisplay: {
      /** Insert a display (block) math node with the given LaTeX. */
      insertMathDisplay: (latex?: string) => ReturnType;
    };
  }
}

/**
 * CommonMark lets a backslash escape any ASCII punctuation, and math
 * content reaches us as raw source, so a `\X` in it is ambiguous: either a
 * LaTeX command or a Markdown escape (e.g. `RRF\_Score`, `\sum\_{m \in M}`
 * — the usual form for escaped formulas).
 *
 * Rule: `\X` where KaTeX (0.16.x) knows `\X` as a control sequence is kept
 * as-is (`\$`, `\%`, `\&`, `\#`, `\{`, `\}`, `\^`, `\\`, `\|`, `\~`, `\,`,
 * `\;`, …), as are all letter commands (`\in`, `\sum`, …). Every other
 * `\X` is undefined in KaTeX (a red "undefined control sequence" error), so
 * it is treated as a Markdown escape and reduced to the bare character.
 *
 * Special case: KaTeX *does* define `\_`, but as a literal underscore
 * (text-mode semantics). In a math context an escaped underscore is an
 * author wanting a subscript, so `\_` → `_`. (Trade-off: `\text{a\_b}`,
 * which used to render a literal `_`, now subscripts; a literal `_` inside
 * math can no longer be written — it is a pathological case.)
 *
 * Applied at render time only: the document keeps the raw source, so the
 * Markdown round-trip is byte-stable.
 */
// Punctuation that KaTeX 0.16.47 renders as `\X` — never unescaped.
// (Empirically verified against the pinned KaTeX; re-check if the version
// moves, since a newly defined sequence would then be mis-unescaped.)
const KATEX_PUNCT_KEEP = new Set("!\"#$%&',.:;=>\\^`{|}~".split(""));

export function normalizeMathLatex(latex: string): string {
  return latex.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, (m, p: string) =>
    p === "_" || !KATEX_PUNCT_KEEP.has(p) ? p : m,
  );
}

/** Render LaTeX to KaTeX HTML. Never throws (errors render in red). */
export function renderMath(latex: string, display: boolean): string {
  try {
    return katex.renderToString(normalizeMathLatex(latex), {
      throwOnError: false,
      displayMode: display,
      output: "html",
    });
  } catch {
    return `<span class="math-error">${escapeHtml(latex)}</span>`;
  }
}

// ---------------------------------------------------------------------------
// markdown-it rules
// ---------------------------------------------------------------------------

/**
 * Block rule: a line that is exactly `$$latex$$` (single line) or a line
 * starting with `$$` followed by lines up to one ending with `$$`.
 */
function blockMathRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const start = state.bMarks[startLine] + state.tShift[startLine];
  if (state.sCount[startLine] > 3) return false;
  if (state.src.slice(start, start + 2) !== "$$") return false;

  const lineEnd = state.eMarks[startLine];
  const rest = state.src.slice(start + 2, lineEnd);

  let content: string | undefined;
  let nextLine = -1;

  const closeMatch = rest.match(/\$\$/);
  if (closeMatch && rest.slice(closeMatch.index! + 2).trim() === "") {
    // Single-line display math: $$...$$ (slice past the closing $$).
    content = rest.slice(0, closeMatch.index);
    nextLine = startLine + 1;
  } else if (rest.trim() === "") {
    // Multi-line: opening line is exactly $$
    const parts: string[] = [];
    let line = startLine + 1;
    while (line < endLine) {
      const ls = state.bMarks[line] + state.tShift[line];
      const le = state.eMarks[line];
      const text = state.src.slice(ls, le);
      if (text.endsWith("$$")) {
        parts.push(text.slice(0, -2));
        content = parts.join("\n");
        nextLine = line + 1;
        break;
      }
      parts.push(text);
      line++;
    }
    if (nextLine < 0) return false; // unclosed
  } else {
    return false; // trailing content on an opening/closing line
  }

  if (content === undefined || content.trim() === "") return false;
  if (silent) return true;

  const token = state.push("math_display", "div", 0);
  token.content = content.trim();
  token.map = [startLine, nextLine];
  state.line = nextLine;
  return true;
}

/**
 * Inline rule: `$...$` — non-empty, no `$` inside, no space adjacent to the
 * delimiters, not part of `$$`, and not a currency fragment like `$1`.
 */
function inlineMathRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  const src = state.src;
  if (src[start] !== "$") return false;
  if (src[start + 1] === "$" || src[start + 1] === " ") return false;

  const max = state.posMax;
  for (let i = start + 1; i < max; i++) {
    if (src[i] !== "$") continue;
    if (src[i + 1] === "$") continue; // closing of a $$ pair — not ours
    if (src[i - 1] === " ") continue; // `$ a $` is not math
    if (i + 1 < max && /\d/.test(src[i + 1])) continue; // `$1` currency
    const content = src.slice(start + 1, i);
    if (content.trim() === "" || content.includes("$")) return false;
    if (silent) return true;

    const token = state.push("math_inline", "span", 0);
    token.content = content;
    state.pos = i + 1;
    return true;
  }
  return false;
}

const registeredMds = new WeakSet<object>();

/** Register math rules + renderer on the parser's markdown-it instance. */
export function setupMathRules(md: MarkdownIt): void {
  if (registeredMds.has(md)) return;
  registeredMds.add(md);

  md.block.ruler.before("paragraph", "math_display", blockMathRule);
  md.inline.ruler.before("emphasis", "math_inline", inlineMathRule);

  md.renderer.rules.math_display = (tokens: Token[], i: number) => {
    const t = tokens[i];
    return `<div data-type="math-display" data-latex="${escapeAttr(t.content)}"></div>\n`;
  };
  md.renderer.rules.math_inline = (tokens: Token[], i: number) => {
    const t = tokens[i];
    return `<span data-type="math-inline" data-latex="${escapeAttr(t.content)}"></span>`;
  };
}

// ---------------------------------------------------------------------------
// KaTeX node views + double-click editing
// ---------------------------------------------------------------------------

/**
 * Node view that renders the node's LaTeX through KaTeX into its own DOM
 * element and re-renders on attribute changes. (prosemirror-view node
 * decorations don't support custom HTML, so node views are the supported
 * path for atom rendering.)
 */
function mathNodeView(display: boolean) {
  const nodeName = display ? "mathDisplay" : "mathInline";
  return (ctx: { node: PmNode }) => {
    const dom = document.createElement(display ? "div" : "span");
    dom.className = display ? "math-display-katex" : "math-inline-katex";
    dom.innerHTML = renderMath((ctx.node.attrs.latex ?? "") as string, display);
    return {
      dom,
      update(node: PmNode) {
        if (node.type.name !== nodeName) return false;
        dom.innerHTML = renderMath((node.attrs.latex ?? "") as string, display);
        return true;
      },
    };
  };
}

const mathPluginKey = new PluginKey("nibwellMath");

/** Double-click on a math node edits its LaTeX via a prompt. */
export function mathPlugin(): Plugin {
  return new Plugin({
    key: mathPluginKey,
    props: {
      handleDoubleClick(view, pos) {
        const { doc } = view.state;
        const $pos = doc.resolve(pos);
        for (let depth = $pos.depth; depth > 0; depth--) {
          const node = $pos.node(depth);
          if (node.type.name === "mathInline" || node.type.name === "mathDisplay") {
            const latex = (node.attrs.latex ?? "") as string;
            const next = window.prompt("LaTeX:", latex);
            if (next === null) return false;
            const from = $pos.start(depth);
            view.dispatch(view.state.tr.setNodeMarkup(from, null, { ...node.attrs, latex: next }));
            return true;
          }
        }
        return false;
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Paste-time repair of double-escaped LaTeX (known-issues.md #1)
// ---------------------------------------------------------------------------

/**
 * Repair double-escaped LaTeX artifacts: `\\` + ASCII letter → `\` + letter
 * (`\\vec` → `\vec`, `\\approx` → `\approx`). Such content comes from copying
 * out of an "escaped" context (LLM JSON output, code blocks, Python strings).
 *
 * A real LaTeX line break is almost always followed by whitespace, a newline,
 * `&` or `[` (aligned/gathered rows, `\\[2pt]`) — those cases are untouched.
 * Accepted risk: a line break directly followed by a letter with no space
 * (`y\\z`) is read as `\z` — does not occur in real formulas. Not covered,
 * deliberately: multi-level escaping (`\\\\vec`) and `\\` before a non-letter
 * (`\\,`, `\\;`). Idempotent on already-clean LaTeX.
 */
export function repairDoubledBackslashes(latex: string): string {
  return latex.replace(/\\\\([A-Za-z])/g, "\\$1");
}

/** A `$...$` / `$$...$$` span found in a plain text node. */
interface MathSpan {
  start: number;
  end: number;
  latex: string;
  display: boolean;
}

/**
 * Find math spans in a plain text node. Mirrors the constraints of the
 * markdown-it rules in this file (no space adjacent to the delimiters, no
 * `$` inside, `$1`-style currency excluded, a `$$` pair never starts an
 * inline span) so text pasted from a web page is recognized the same way
 * text pasted as plain Markdown is.
 */
export function findMathSpans(text: string): MathSpan[] {
  const spans: MathSpan[] = [];
  const max = text.length;
  let i = 0;
  while (i < max) {
    if (text[i] !== "$") {
      i++;
      continue;
    }
    if (text[i + 1] === "$") {
      // Display candidate: look for the closing $$.
      const close = text.indexOf("$$", i + 2);
      if (close > i + 2 && text.slice(i + 2, close).trim() !== "") {
        spans.push({ start: i, end: close + 2, latex: text.slice(i + 2, close), display: true });
        i = close + 2;
        continue;
      }
      i++;
      continue;
    }
    if (text[i + 1] === " ") {
      i++;
      continue;
    }
    // Inline candidate: look for the closing $.
    let j = i + 1;
    let close = -1;
    while (j < max) {
      if (text[j] !== "$") {
        j++;
        continue;
      }
      if (text[j + 1] === "$") {
        j += 2;
        continue; // a $$ pair — not ours
      }
      if (text[j - 1] === " ") {
        j++;
        continue;
      }
      if (j + 1 < max && /\d/.test(text[j + 1])) {
        j++;
        continue; // `$1` currency
      }
      close = j;
      break;
    }
    if (close > i + 1 && !text.slice(i + 1, close).includes("$")) {
      spans.push({ start: i, end: close + 1, latex: text.slice(i + 1, close), display: false });
      i = close + 1;
      continue;
    }
    i++;
  }
  return spans;
}

/** True when `node` sits inside a `<code>` or `<pre>` ancestor. */
function inCodeContext(node: Text): boolean {
  let p: Element | null = node.parentElement;
  while (p && p.tagName !== "BODY") {
    if (p.tagName === "CODE" || p.tagName === "PRE") return true;
    p = p.parentElement;
  }
  return false;
}

/**
 * Turn `$...$` / `$$...$$` spans in the pasted HTML into the math node
 * markup (`<span data-type="math-inline" data-latex=...>` /
 * `<div data-type="math-display" ...>`) that the math extensions' parseHTML
 * rules understand, with the LaTeX already repaired. Text nodes inside
 * `<code>`/`<pre>` are left alone (a `$` in a code snippet is not math).
 * Returns the original string when no math spans are present, so the caller
 * can skip re-serialization.
 */
export function injectMathSpansIntoHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const body = doc.body;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!inCodeContext(n as Text)) targets.push(n as Text);
  }
  let changed = false;
  for (const t of targets) {
    const spans = findMathSpans(t.data);
    if (spans.length === 0) continue;
    changed = true;
    const frag = doc.createDocumentFragment();
    let pos = 0;
    for (const s of spans) {
      if (s.start > pos) frag.appendChild(doc.createTextNode(t.data.slice(pos, s.start)));
      const el = doc.createElement(s.display ? "div" : "span");
      el.setAttribute("data-type", s.display ? "math-display" : "math-inline");
      const latex = repairDoubledBackslashes(s.latex);
      el.setAttribute("data-latex", escapeAttr(latex));
      el.textContent = latex;
      frag.appendChild(el);
      pos = s.end;
    }
    if (pos < t.data.length) frag.appendChild(doc.createTextNode(t.data.slice(pos)));
    t.replaceWith(frag);
  }
  if (!changed) return html;
  return body.innerHTML;
}

const MATH_NODE_NAMES = new Set(["mathInline", "mathDisplay"]);

/**
 * Recursively re-write the `latex` attribute of math nodes in `node`.
 * `changed` is a one-slot flag set when any math node is repaired. Nodes that
 * need no repair keep their original reference.
 */
function repairMathNode(node: PmNode, changed: boolean[]): PmNode {
  if (MATH_NODE_NAMES.has(node.type.name)) {
    const latex = (node.attrs.latex ?? "") as string;
    const fixed = repairDoubledBackslashes(latex);
    if (fixed !== latex) {
      changed[0] = true;
      return node.type.create({ ...node.attrs, latex: fixed });
    }
    return node;
  }
  if (node.isAtom) return node;
  let nodeChanged = false;
  const kids: PmNode[] = [];
  node.content.forEach((child) => {
    const r = repairMathNode(child, changed);
    if (r !== child) nodeChanged = true;
    kids.push(r);
  });
  if (!nodeChanged) return node;
  return node.type.create(node.attrs, kids, node.marks);
}

const mathPasteRepairKey = new PluginKey("nibwellMathPasteRepair");

/**
 * Repair math in pasted content. prosemirror-view calls:
 * - `transformPastedHTML` on the raw clipboard HTML before the DOM parse —
 *   converts `$...$` / `$$...$$` spans found in web-pasted text into math
 *   node markup (so a formula copied from a chat/web page lands as a math
 *   node, not as raw text), with the LaTeX already repaired;
 * - `transformPasted` on the parsed slice — repairs any math nodes that were
 *   built by the plain-text Markdown path (tiptap-markdown's
 *   `clipboardTextParser`).
 * Both feed the same `repairDoubledBackslashes` rule, so a formula pasted
 * with double backslashes lands clean and the next save persists clean
 * LaTeX. Opening a file does not go through these paths.
 */
export function mathPasteRepairPlugin(): Plugin {
  return new Plugin({
    key: mathPasteRepairKey,
    props: {
      transformPastedHTML(html: string): string {
        return injectMathSpansIntoHtml(html);
      },
      transformPasted(slice: Slice): Slice {
        const changed = [false];
        const kids: PmNode[] = [];
        slice.content.forEach((node) => kids.push(repairMathNode(node, changed)));
        if (!changed[0]) return slice;
        return new Slice(Fragment.from(kids), slice.openStart, slice.openEnd);
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Node extensions
// ---------------------------------------------------------------------------

function mathSerialize(state: MarkdownSerializerState, node: PmNode, display: boolean): void {
  const latex = ((node.attrs.latex ?? "") as string).trim();
  if (display) {
    state.write(`$$\n${latex}\n$$`);
    state.closeBlock(node);
  } else {
    state.write(`$${latex}$`);
  }
}

export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      latex: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="math-inline"]',
        getAttrs: (dom) => ({ latex: (dom as HTMLElement).getAttribute("data-latex") ?? "" }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    // Source text as fallback content (clipboard, print); the node view
    // renders KaTeX in the editor instead.
    return ["span", { "data-latex": node.attrs.latex, ...HTMLAttributes }, node.attrs.latex ?? ""];
  },

  addNodeView() {
    return mathNodeView(false);
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PmNode) {
          mathSerialize(state, node, false);
        },
        parse: {
          setup(md: MarkdownIt) {
            setupMathRules(md);
          },
        },
      },
    };
  },

  addCommands() {
    return {
      insertMathInline:
        (latex?: string) =>
        ({ commands }: CommandProps) => {
          const value = latex ?? "E=mc^2";
          return commands.insertContent({
            type: this.name,
            attrs: { latex: value },
          });
        },
    };
  },
});

export const MathDisplay = Node.create({
  name: "mathDisplay",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      latex: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="math-display"]',
        getAttrs: (dom) => ({ latex: (dom as HTMLElement).getAttribute("data-latex") ?? "" }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["div", { "data-latex": node.attrs.latex, ...HTMLAttributes }, node.attrs.latex ?? ""];
  },

  addNodeView() {
    return mathNodeView(true);
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PmNode) {
          mathSerialize(state, node, true);
        },
        parse: {
          setup(md: MarkdownIt) {
            setupMathRules(md);
          },
        },
      },
    };
  },

  addCommands() {
    return {
      insertMathDisplay:
        (latex?: string) =>
        ({ commands }: CommandProps) => {
          const value = latex ?? "\\int_0^1 x\\,dx";
          return commands.insertContent({
            type: this.name,
            attrs: { latex: value },
          });
        },
    };
  },
});

export function mathExtensions() {
  return [
    MathInline,
    MathDisplay,
    Extension.create({
      name: "nibwellMathRendering",
      addProseMirrorPlugins() {
        return [mathPlugin(), mathPasteRepairPlugin()];
      },
    }),
  ];
}
