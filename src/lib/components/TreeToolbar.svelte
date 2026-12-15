<script lang="ts">
  import type { FileTreeStore } from "$lib/stores/filetree.svelte";

  interface Props {
    store: FileTreeStore;
    /** Path of the currently open document (drives "Find folder"). */
    activePath?: string | null;
  }

  let { store, activePath = null }: Props = $props();
  let refreshing = $state(false);
  let revealing = $state(false);

  async function refresh() {
    refreshing = true;
    try {
      await store.refresh();
    } finally {
      refreshing = false;
    }
  }

  /** Expand the tree to the folder containing the open document. */
  async function findFolder() {
    if (!activePath) return;
    revealing = true;
    try {
      await store.revealInTree(activePath);
    } finally {
      revealing = false;
    }
  }
</script>

<div class="toolbar">
  <span class="title">Files</span>
  <input
    type="search"
    class="filter"
    placeholder="Filter…"
    bind:value={store.filter}
    aria-label="Filter files"
  />
  <button
    class="icon-btn"
    onclick={refresh}
    disabled={refreshing}
    title="Refresh"
    aria-label="Refresh"
  >
    {refreshing ? "…" : "⟳"}
  </button>
  <button
    class="icon-btn"
    onclick={findFolder}
    disabled={!activePath || revealing}
    title="Find folder"
    aria-label="Find folder"
  >
    {revealing ? "…" : "📂"}
  </button>
</div>

<style>
  .toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-bottom: 1px solid rgba(127, 127, 127, 0.25);
  }

  .title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    opacity: 0.6;
    flex: 0 0 auto;
  }

  .filter {
    flex: 1;
    min-width: 0;
    font-size: 12.5px;
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid rgba(127, 127, 127, 0.3);
    background: transparent;
    color: inherit;
    outline: none;
  }

  .filter:focus {
    border-color: rgba(127, 127, 127, 0.6);
  }

  .icon-btn {
    flex: 0 0 auto;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 14px;
    cursor: pointer;
    padding: 4px 6px;
    border-radius: 6px;
  }

  .icon-btn:hover:not(:disabled) {
    background: rgba(127, 127, 127, 0.15);
  }

  .icon-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
