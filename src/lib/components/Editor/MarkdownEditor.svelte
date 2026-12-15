<script lang="ts">
  import { untrack } from "svelte";
  import type { AnyExtension, Editor } from "@tiptap/core";
  import { createEditor, getMarkdown } from "$lib/tiptap/editor";

  interface Props {
    /** Initial Markdown content. */
    content: string;
    /** Bound to the live TipTap instance (null until mounted). */
    editor: Editor | null;
    onUpdate?: (markdown: string, editor: Editor) => void;
    /** Optional plugin-contributed TipTap extensions. */
    extraExtensions?: AnyExtension[];
    /** Bumped when plugin extensions change; forces a clean editor rebuild. */
    schemaVersion?: number;
    /** Optional right-click handler (used for plugin editor context menu items). */
    onContextMenu?: (e: MouseEvent) => void;
  }

  let {
    content,
    editor = $bindable(null),
    onUpdate,
    extraExtensions = [],
    schemaVersion = 0,
    onContextMenu,
  }: Props = $props();

  let host = $state<HTMLElement | null>(null);

  $effect(() => {
    const el = host;
    void schemaVersion;
    if (!el) return;

    const currentMd = untrack(() => (editor && !editor.isDestroyed ? getMarkdown(editor) : content));
    const exts = untrack(() => extraExtensions);
    const ed = createEditor({
      element: el,
      content: currentMd,
      onUpdate,
      extraExtensions: exts,
    });
    editor = ed;
    return () => {
      ed.destroy();
      if (editor === ed) editor = null;
    };
  });
</script>

<div
  class="md-host"
  role="region"
  aria-label="Markdown editor"
  bind:this={host}
  oncontextmenu={onContextMenu}
></div>

<style>
  .md-host {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 1.5rem 2rem 4rem;
  }
</style>
