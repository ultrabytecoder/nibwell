<script lang="ts">
  /** A single context-menu entry. */
  export interface ContextMenuItem {
    id: string;
    label: string;
  }

  interface Props {
    /** Requested position (viewport coordinates, usually the cursor). */
    x: number;
    y: number;
    items: ContextMenuItem[];
    /** Called with the item id just before `onClose` (the menu closes
     *  immediately after, so page handlers may still read their state). */
    onSelect: (id: string) => void;
    onClose: () => void;
  }

  let { x, y, items, onSelect, onClose }: Props = $props();

  let menuEl = $state<HTMLElement | null>(null);
  /** Shift keeping the menu inside the viewport (measured on mount). */
  let shift = $state<{ dx: number; dy: number } | null>(null);

  $effect(() => {
    const el = menuEl;
    if (!el) return;
    const margin = 4;
    const left = Math.max(margin, Math.min(x, window.innerWidth - el.offsetWidth - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - el.offsetHeight - margin));
    shift = { dx: left - x, dy: top - y };
  });

  const pos = $derived({ left: x + (shift?.dx ?? 0), top: y + (shift?.dy ?? 0) });

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onClose();
  }

  /** Close on a click anywhere outside the menu. */
  function onWindowClick(e: MouseEvent) {
    if (e.target instanceof Node && menuEl?.contains(e.target)) return;
    onClose();
  }

  function onItem(item: ContextMenuItem) {
    onSelect(item.id);
    onClose();
  }
</script>

<svelte:window
  onkeydown={onKeydown}
  onclick={onWindowClick}
  onscrollcapture={onClose}
  onblur={onClose}
/>

<div class="ctx-menu" role="menu" bind:this={menuEl} style="left: {pos.left}px; top: {pos.top}px;">
  {#each items as item (item.id)}
    <button class="item" role="menuitem" onclick={() => onItem(item)}>{item.label}</button>
  {/each}
</div>

<style>
  .ctx-menu {
    position: fixed;
    z-index: 60;
    min-width: 160px;
    padding: 4px;
    background: var(--bg-raised);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.25);
    display: flex;
    flex-direction: column;
  }

  .item {
    display: block;
    width: 100%;
    padding: 6px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    font-size: 0.85rem;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }

  .item:hover {
    background: rgba(127, 127, 127, 0.18);
  }
</style>
