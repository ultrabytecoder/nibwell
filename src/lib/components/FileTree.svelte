<script lang="ts">
  import type { FileTreeStore } from "$lib/stores/filetree.svelte";
  import type { TreeNode } from "$lib/ipc/types";
  import { ROW_HEIGHT, computeWindow } from "$lib/utils/virtual-list";
  import { isMarkdownPath } from "$lib/utils/file-kind";
  import { createEventDispatcher } from "svelte";

  interface Props {
    store: FileTreeStore;
  }

  let { store }: Props = $props();

  const dispatch = createEventDispatcher<{
    openfile: string;
    /** Right-click on a row (cursor coords for menu placement). */
    treecontextmenu: { node: TreeNode; x: number; y: number };
  }>();

  let scrollEl = $state<HTMLElement | null>(null);
  let scrollTop = $state(0);
  let viewport = $state(0);

  const items = $derived(store.visible());
  const win = $derived(computeWindow(scrollTop, viewport, items.length));

  function onScroll() {
    if (scrollEl) scrollTop = scrollEl.scrollTop;
  }

  function measure() {
    if (scrollEl) viewport = scrollEl.clientHeight;
  }

  $effect(() => {
    measure();
    const el = scrollEl;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });

  // Scroll the revealed file into view (one-shot signal from "Find folder").
  // Runs after the store expands the path's ancestors, so `items` already
  // contains the row. Consumes the signal so it does not re-fire.
  $effect(() => {
    const target = store.scrollToPath;
    if (!target) return;
    store.scrollToPath = null; // consume before computing (avoids re-trigger)
    const el = scrollEl;
    if (!el) return;
    const idx = items.findIndex((it) => it.node.path === target);
    if (idx < 0) return; // filtered out or not (yet) visible
    const center = idx * ROW_HEIGHT + ROW_HEIGHT / 2;
    const top = Math.max(0, center - el.clientHeight / 2);
    if (typeof el.scrollTo === "function") el.scrollTo({ top, behavior: "smooth" });
  });

  function rowClick(e: MouseEvent | KeyboardEvent, node: TreeNode) {
    e.stopPropagation();
    if (node.isDir) void store.toggle(node);
    // For files, the row highlights when the document actually becomes active
    // (the page syncs `selected` to the active tab), not on the click itself.
    else dispatch("openfile", node.path);
  }

  function onRowContext(e: MouseEvent, node: TreeNode) {
    e.preventDefault();
    dispatch("treecontextmenu", { node, x: e.clientX, y: e.clientY });
  }

  function icon(node: TreeNode): string {
    if (node.isDir) return store.expanded[node.path] ? "📂" : "📁";
    return isMarkdownPath(node.name) ? "📝" : "📄";
  }
</script>

<div class="tree" bind:this={scrollEl} onscroll={onScroll} role="tree">
  {#if items.length === 0}
    <div class="empty">No files</div>
  {:else}
    <div style="height: {win.totalHeight}px; position: relative;">
      {#each items.slice(win.start, win.end) as item, i (item.node.path)}
        {@const row = win.start + i}
        <div
          class="row"
          role="treeitem"
          tabindex="0"
          aria-level={item.depth + 1}
          aria-expanded={item.node.isDir ? Boolean(store.expanded[item.node.path]) : undefined}
          aria-selected={store.selected === item.node.path}
          style="transform: translateY({row * ROW_HEIGHT}px); padding-left: {item.depth * 14 +
            4}px;"
          class:file-row={!item.node.isDir}
          class:selected={store.selected === item.node.path}
          onclick={(e) => rowClick(e, item.node)}
          onkeydown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              rowClick(e, item.node);
            }
          }}
          oncontextmenu={(e) => onRowContext(e, item.node)}
        >
          <span class="icon" aria-hidden="true">{icon(item.node)}</span>
          <span class="name">{item.node.name}</span>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .tree {
    /* 3:1 with the recent-files panel below it in the sidebar (only caller). */
    flex: 3;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .empty {
    padding: 1rem;
    opacity: 0.6;
    font-size: 0.9rem;
  }

  .row {
    position: absolute;
    left: 0;
    right: 0;
    /* keep in sync with ROW_HEIGHT in virtual-list.ts */
    height: 28px;
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
    overflow: hidden;
  }

  .row:hover {
    background: rgba(127, 127, 127, 0.12);
  }

  .row.selected {
    background: rgba(127, 127, 127, 0.22);
  }

  .icon {
    flex: 0 0 auto;
    font-size: 14px;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 13.5px;
  }
</style>
