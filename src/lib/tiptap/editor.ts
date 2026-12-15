/**
 * TipTap editor factory with Markdown round-trip (tiptap-markdown).
 */

import { Editor } from "@tiptap/core";
import type { AnyExtension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import Placeholder from "@tiptap/extension-placeholder";

import { Markdown } from "tiptap-markdown";

import { imageExtensions } from "./extensions/image-local";
import { mathExtensions } from "./extensions/math";
import { mermaidExtensions } from "./extensions/mermaid";
import { footnoteExtensions } from "./extensions/footnote";
import { tableExtensions } from "./extensions/table";
import { codeBlockExtensions } from "./extensions/code-block";
import { keymapExtension } from "./extensions/keymap";

import { getMarkdown } from "./serialize";
import { searchExtension } from "$lib/utils/search";

export interface CreateEditorOptions {
  element?: HTMLElement;
  /** Initial document as a Markdown string. */
  content: string;
  onUpdate?: (markdown: string, editor: Editor) => void;
  /** Optional plugin-contributed TipTap extensions. */
  extraExtensions?: AnyExtension[];
}

/** Extensions shared by the editor and tests. */
export function createExtensions(extraExtensions: AnyExtension[] = []): AnyExtension[] {
  return [
    StarterKit.configure({ codeBlock: false }),
    ...codeBlockExtensions(),
    Link.configure({
      openOnClick: false,
      autolink: true,
      HTMLAttributes: { rel: "noopener noreferrer" },
    }),
    ...imageExtensions(),
    ...mathExtensions(),
    ...mermaidExtensions(),
    ...footnoteExtensions(),
    ...tableExtensions(),
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({
      placeholder: "Start writing…",
    }),
    keymapExtension,
    searchExtension(),
    ...extraExtensions,
    Markdown.configure({
      html: false,
      linkify: true,
      breaks: false,
      tightLists: true,
      bulletListMarker: "-",
      transformPastedText: true,
      transformCopiedText: true,
    }),
  ];
}

/**
 * Create a TipTap editor. Pass `content` as Markdown — the Markdown
 * extension parses it on create and re-parses on `setContent`.
 */
export function createEditor({
  element,
  content,
  onUpdate,
  extraExtensions,
}: CreateEditorOptions): Editor {
  const editor = new Editor({
    element,
    extensions: createExtensions(extraExtensions),
    content,
    editorProps: {
      attributes: {
        class: "tiptap-editor",
        "data-placeholder": "Start writing…",
      },
    },
  });

  if (onUpdate) {
    editor.on("update", ({ editor: e }) => {
      onUpdate(getMarkdown(e), e);
    });
  }

  return editor;
}

// Re-export so callers don't import the serialize module directly.
export { getMarkdown, setMarkdown } from "./serialize";
