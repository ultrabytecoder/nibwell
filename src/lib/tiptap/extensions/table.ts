/**
 * GFM tables with column alignment.
 *
 * TipTap's stock table cells carry no alignment, so we extend the header
 * and body cells with an `align` attribute (parsed from the `style`
 * markdown-it emits for `:---` / `:---:` / `---:`) and re-implement the
 * markdown serialization with an alignment-aware delimiter row.
 */

import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import type { AnyExtension, Attributes } from "@tiptap/core";
import type { MarkdownSerializerState } from "prosemirror-markdown";
import type { Node as PmNode } from "@tiptap/pm/model";

import { imageMarkdownString } from "./image-local";

/** Direct children of a PM node (same helper tiptap-markdown uses). */
function childNodes(node: PmNode | null | undefined): PmNode[] {
  return [...(node?.content?.content ?? [])];
}

/** tiptap-markdown's MarkdownSerializerState adds an `inTable` flag. */
type MdState = MarkdownSerializerState & { inTable?: boolean };

/** Context TipTap binds to `addAttributes` (the parent chain's function). */
interface AttrsContext {
  parent?: (() => Attributes) | null;
}

type Align = "left" | "center" | "right" | null;

function hasSpan(node: PmNode): boolean {
  return (node.attrs.colspan as number) > 1 || (node.attrs.rowspan as number) > 1;
}

function isMarkdownSerializable(node: PmNode): boolean {
  const rows = childNodes(node);
  const firstRow = rows[0];
  const bodyRows = rows.slice(1);
  if (
    childNodes(firstRow).some(
      (cell) => cell.type.name !== "tableHeader" || hasSpan(cell) || cell.childCount > 1,
    )
  ) {
    return false;
  }
  if (
    bodyRows.some((row) =>
      childNodes(row).some(
        (cell) => cell.type.name === "tableHeader" || hasSpan(cell) || cell.childCount > 1,
      ),
    )
  ) {
    return false;
  }
  return true;
}

function alignOf(cell: PmNode | null | undefined): Align {
  const a = (cell?.attrs.align ?? null) as Align;
  return a === "left" || a === "center" || a === "right" ? a : null;
}

function delimiterFor(align: Align): string {
  switch (align) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

const alignAttributes = () => ({
  align: {
    default: null,
    parseHTML: (element: HTMLElement): Align => {
      const ta = element.style?.textAlign;
      return ta === "left" || ta === "center" || ta === "right" ? ta : null;
    },
    renderHTML: (attributes: { align?: Align }) =>
      attributes.align ? { style: `text-align: ${attributes.align}` } : {},
  },
});

export const TableLocal = Table.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: MdState, node: PmNode) {
          state.inTable = true;
          try {
            const serializable = isMarkdownSerializable(node);
            node.forEach((row, _p, i) => {
              state.write("| ");
              row.forEach((col, _p2, j) => {
                if (j) state.write(" | ");
                const cellContent = col.firstChild;
                if (!cellContent) return;
                if (cellContent.type.name === "image") {
                  // The image is a block atom (childCount 0), so the generic
                  // renderInline/text path would drop it. `![alt](src)` is
                  // valid GFM inline content, so emit it directly — it
                  // round-trips back to an image inside the cell.
                  // GFM cells are pipe-delimited, so escape any literal `|`
                  // (alt/title can carry them; the src is URL-encoded and
                  // pipe-free) or the cell structure would be corrupted.
                  const src = (cellContent.attrs.src ?? null) as string | null;
                  if (src) {
                    state.write(
                      imageMarkdownString(
                        src,
                        (cellContent.attrs.alt ?? "") as string,
                        (cellContent.attrs.title ?? null) as string | null,
                      ).replace(/\|/g, "\\|"),
                    );
                  }
                } else if (cellContent.isAtom) {
                  // Other block atoms (e.g. display math) have no inline
                  // content; emit a best-effort text form so the content is
                  // not silently lost in a non-renderable cell.
                  // TODO: mathDisplay inside table cells loses its $$
                  // wrapping; consider a serializeAtomToMarkdown helper for
                  // non-image atoms.
                  const text =
                    cellContent.textContent || ((cellContent.attrs.latex as string) ?? "");
                  if (text) state.text(text, true);
                } else if (cellContent.childCount > 0) {
                  if (serializable) {
                    state.renderInline(cellContent);
                  } else {
                    // Lossy fallback for non-GFM tables (spans, multi-paragraph
                    // cells): keep the text so nothing is silently dropped.
                    state.text(cellContent.textContent, true);
                  }
                }
              });
              state.write(" |");
              state.ensureNewLine();
              if (!i) {
                const seps = Array.from({ length: row.childCount }, (_, j) =>
                  delimiterFor(alignOf(row.child(j))),
                ).join(" | ");
                state.write(`| ${seps} |`);
                state.ensureNewLine();
              }
            });
          } finally {
            // Restore even if serialization throws mid-table.
            state.inTable = false;
          }
          state.closeBlock(node);
        },
      },
    };
  },
});

export const TableHeaderLocal = TableHeader.extend({
  addAttributes() {
    const parent = (this as AttrsContext).parent?.() ?? {};
    return { ...parent, ...alignAttributes() };
  },
});

export const TableCellLocal = TableCell.extend({
  addAttributes() {
    const parent = (this as AttrsContext).parent?.() ?? {};
    return { ...parent, ...alignAttributes() };
  },
});

export function tableExtensions(): AnyExtension[] {
  return [TableLocal, TableRow, TableHeaderLocal, TableCellLocal];
}
