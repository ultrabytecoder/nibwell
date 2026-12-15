<script lang="ts">
  import type { RecentEntry } from "$lib/utils/recents";

  interface Props {
    entries: RecentEntry[];
    onOpen: (path: string) => void;
    onRemove: (path: string) => void;
  }

  let { entries, onOpen, onRemove }: Props = $props();
</script>

{#if entries.length}
  <div class="recents">
    <div class="header">Recent files</div>
    {#each entries as entry (entry.path)}
      <div
        class="item"
        role="button"
        tabindex="0"
        title={entry.path}
        onclick={() => onOpen(entry.path)}
        onkeydown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(entry.path);
          }
        }}
      >
        <span class="name">{entry.name}</span>
        <button
          class="remove"
          title="Remove from recent"
          aria-label="Remove from recent"
          onclick={(e) => {
            e.stopPropagation();
            onRemove(entry.path);
          }}>✕</button
        >
      </div>
    {/each}
  </div>
{/if}

<style>
  .recents {
    /* Sidebar panel: takes the remaining 1/4 below the file tree and scrolls
       internally. In the welcome screen (non-flex parent) `flex`/`min-height`
       are inert and the list simply grows with its content. */
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 8px;
  }

  .header {
    /* Stays pinned while the list scrolls in the sidebar panel. */
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--bg-panel);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    opacity: 0.55;
    padding: 4px 6px;
  }

  .item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 6px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 13px;
  }

  .item:hover {
    background: rgba(127, 127, 127, 0.12);
  }

  .name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .remove {
    flex: 0 0 auto;
    border: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 10px;
    opacity: 0;
    border-radius: 4px;
    padding: 2px 5px;
  }

  .item:hover .remove {
    opacity: 0.6;
  }

  .remove:hover {
    opacity: 1 !important;
    background: rgba(127, 127, 127, 0.25);
  }
</style>
