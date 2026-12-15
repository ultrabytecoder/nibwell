/**
 * Markdown (de)serialization helpers over tiptap-markdown storage.
 */

import type { Editor } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";

/** Serialize the editor's document to a Markdown string. */
export function getMarkdown(editor: Editor): string {
  const md = (editor.storage as { markdown?: { getMarkdown?: () => string } }).markdown;
  if (!md?.getMarkdown) {
    throw new Error("Markdown extension is not registered on this editor");
  }
  return md.getMarkdown();
}

/**
 * Load Markdown into the editor. `setContent` is overridden by the
 * tiptap-markdown extension to parse Markdown before building the doc.
 */
export function setMarkdown(editor: Editor, markdown: string): void {
  editor.commands.setContent(markdown);
}

/**
 * Parse a Markdown string through the editor's pipeline (including
 * custom math/footnote rules) into the HTML form TipTap consumes.
 */
export function parseMarkdown(editor: Editor, markdown: string): string {
  const storage = editor.storage as unknown as {
    markdown?: { parser?: { parse?: (content: string) => string } };
  };
  return storage.markdown?.parser?.parse?.(markdown) ?? markdown;
}

/** Load a cached ProseMirror doc (fast tab switch, no re-parse). */
export function setNodeContent(editor: Editor, node: PmNode): void {
  editor.commands.setContent(node);
}
