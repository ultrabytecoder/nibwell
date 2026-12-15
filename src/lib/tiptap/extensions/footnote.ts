/**
 * Footnotes: `FootnoteRef` (inline `[^id]`) and `FootnoteDef` (block
 * `[^id]: definition`). Parsing is hooked into the tiptap-markdown pipeline
 * via markdown-it rules; serialization via the extension's markdown spec.
 */

import { Node } from "@tiptap/core";
import type { CommandProps } from "@tiptap/core";
import type { MarkdownIt, StateBlock, StateInline, Token } from "markdown-it";
import type { MarkdownSerializerState } from "prosemirror-markdown";
import type { Node as PmNode } from "@tiptap/pm/model";

import { escapeAttr } from "../utils/escape";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    footnoteDef: {
      /**
       * Insert a footnote reference at the cursor and append the definition
       * at the end of the document. Ids auto-increment.
       */
      insertFootnote: () => ReturnType;
    };
  }
}

const ID_PATTERN = /[\w-]/;

// ---------------------------------------------------------------------------
// markdown-it rules
// ---------------------------------------------------------------------------

/** Inline rule: `[^id]` reference. */
function inlineFootnoteRefRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  const src = state.src;
  if (src[start] !== "[" || src[start + 1] !== "^") return false;

  let i = start + 2;
  const max = state.posMax;
  while (i < max && ID_PATTERN.test(src[i])) i++;
  if (i === start + 2 || src[i] !== "]") return false;
  const id = src.slice(start + 2, i);

  if (silent) return true;
  const token = state.push("footnote_ref", "sup", 0);
  token.content = id;
  state.pos = i + 1;
  return true;
}

/**
 * Block rule: a definition line `[^id]: content`. Continuation lines are
 * indented by 2+ spaces. Pushes an open token, an `inline` token (parsed by
 * markdown-it's core pipeline) and a close token.
 */
function blockFootnoteDefRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const start = state.bMarks[startLine] + state.tShift[startLine];
  if (state.sCount[startLine] > 3) return false;
  if (state.src.slice(start, start + 2) !== "[^") return false;

  let i = start + 2;
  while (i < state.eMarks[startLine] && ID_PATTERN.test(state.src[i])) i++;
  if (i === start + 2 || state.src[i] !== "]" || state.src.slice(i + 1, i + 2) !== ":") {
    return false;
  }
  const id = state.src.slice(start + 2, i);
  let contentStart = i + 2;
  if (state.src[contentStart] === " ") contentStart++;

  const firstLine = state.src.slice(contentStart, state.eMarks[startLine]);
  const lines: string[] = [firstLine];
  let nextLine = startLine + 1;

  while (nextLine < endLine) {
    const ls = state.bMarks[nextLine];
    const le = state.eMarks[nextLine];
    const text = state.src.slice(ls, le);
    // Continuation: indented by 2+ spaces (a blank line ends the definition).
    if (text.trim() === "") break;
    const indent = text.length - text.trimStart().length;
    if (indent < 2) break;
    lines.push(text.trimStart());
    nextLine++;
  }

  if (silent) return true;

  const open = state.push("footnote_def_open", "div", 1);
  open.attrSet("id", id);
  const inline = state.push("inline", "", 0);
  inline.content = lines.join(" ").trim();
  inline.children = [];
  const close = state.push("footnote_def_close", "div", -1);
  close.nesting = -1;
  open.map = [startLine, nextLine];
  close.map = [nextLine - 1, nextLine];
  state.line = nextLine;
  return true;
}

const registeredMds = new WeakSet<object>();

/** Register footnote rules + renderers on the parser's markdown-it. */
export function setupFootnoteRules(md: MarkdownIt): void {
  if (registeredMds.has(md)) return;
  registeredMds.add(md);

  md.inline.ruler.before("link", "footnote_ref", inlineFootnoteRefRule);
  // Before the built-in `reference` rule: it would swallow `[^id]: single-word`
  // definitions as link references (labels may contain `^`).
  md.block.ruler.before("reference", "footnote_def", blockFootnoteDefRule);

  md.renderer.rules.footnote_ref = (tokens: Token[], i: number) => {
    return `<sup data-type="footnote-ref" data-id="${escapeAttr(tokens[i].content)}"></sup>`;
  };
  md.renderer.rules.footnote_def_open = (tokens: Token[], i: number) => {
    const id = tokens[i].attrGet("id") ?? "";
    return `<div data-type="footnote-def" data-id="${escapeAttr(id)}">`;
  };
  md.renderer.rules.footnote_def_close = () => `</div>\n`;
}

// ---------------------------------------------------------------------------
// Node extensions
// ---------------------------------------------------------------------------

export const FootnoteRef = Node.create({
  name: "footnoteRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      id: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'sup[data-type="footnote-ref"]',
        getAttrs: (dom) => ({ id: (dom as HTMLElement).getAttribute("data-id") ?? "" }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["sup", { "data-id": node.attrs.id, class: "footnote-ref", ...HTMLAttributes }];
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PmNode) {
          state.write(`[^${(node.attrs.id ?? "") as string}]`);
        },
        parse: {
          setup(md: MarkdownIt) {
            setupFootnoteRules(md);
          },
        },
      },
    };
  },
});

export const FootnoteDef = Node.create({
  name: "footnoteDef",
  group: "block",
  content: "inline+",

  addAttributes() {
    return {
      id: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="footnote-def"]',
        getAttrs: (dom) => ({ id: (dom as HTMLElement).getAttribute("data-id") ?? "" }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["div", { "data-id": node.attrs.id, class: "footnote-def", ...HTMLAttributes }];
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PmNode) {
          state.write(`[^${(node.attrs.id ?? "") as string}]: `);
          state.renderInline(node);
          state.closeBlock(node);
        },
        parse: {
          setup(md: MarkdownIt) {
            setupFootnoteRules(md);
          },
        },
      },
    };
  },

  addCommands() {
    return {
      /**
       * Insert a footnote reference at the cursor and append the
       * definition at the end of the document. Ids auto-increment.
       */
      insertFootnote:
        () =>
        ({ tr, dispatch }: CommandProps) => {
          const $to = tr.selection.$to;
          // The reference is an inline node — it can only go into a text block.
          if (!$to.parent.isTextblock) return false;
          let max = 0;
          tr.doc.descendants((n) => {
            if (n.type.name === "footnoteDef") {
              const num = parseInt((n.attrs.id ?? "") as string, 10);
              if (!Number.isNaN(num) && num > max) max = num;
            }
            return true;
          });
          const id = String(max + 1);
          const schema = tr.doc.type.schema;
          const refNode = schema.nodes.footnoteRef.create({ id });
          const defNode = schema.nodes.footnoteDef.create({ id }, [schema.text("Footnote text")]);
          tr.insert($to.pos, refNode);
          tr.insert(tr.doc.content.size, defNode);
          if (dispatch) dispatch(tr);
          return true;
        },
    };
  },
});

export function footnoteExtensions() {
  return [FootnoteRef, FootnoteDef];
}
