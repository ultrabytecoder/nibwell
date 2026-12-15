<script lang="ts">
  import type { Tab } from "$lib/stores/session.svelte";

  interface Props {
    tabs: Tab[];
    activePath: string | null;
    onSwitch: (path: string) => void;
    onClose: (path: string) => void;
    onAdd: () => void;
    onSettings?: () => void;
  }

  let { tabs, activePath, onSwitch, onClose, onAdd, onSettings }: Props = $props();
</script>

<div class="tabbar" role="tablist">
  {#each tabs as tab (tab.id)}
    <div
      class="tab"
      role="tab"
      tabindex={tab.path === activePath ? 0 : -1}
      aria-selected={tab.path === activePath}
      class:active={tab.path === activePath}
      class:dirty={tab.content !== tab.diskContent}
      title={tab.path}
      onclick={() => onSwitch(tab.path)}
      onkeydown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSwitch(tab.path);
        }
      }}
      onmousedown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onClose(tab.path);
        }
      }}
    >
      <span class="tab-name">
        {tab.name}
        {#if tab.conflict}<span class="warn" title="Conflict">⚠</span>{/if}
        {#if tab.error}<span class="err" title={tab.error}>✖</span>{/if}
      </span>
      {#if tab.content !== tab.diskContent}<span class="dot" title="Unsaved changes">●</span>{/if}
      <button
        class="tab-close"
        title="Close"
        aria-label="Close tab"
        onclick={(e) => {
          e.stopPropagation();
          onClose(tab.path);
        }}>✕</button
      >
    </div>
  {/each}
  <button class="add" title="Open file (Ctrl+O)" aria-label="Open file" onclick={onAdd}>+</button>
  {#if onSettings}
    <button class="add" title="Settings (Ctrl+,)" aria-label="Settings" onclick={onSettings}
      >⚙</button
    >
  {/if}
</div>

<style>
  .tabbar {
    display: flex;
    align-items: stretch;
    overflow-x: auto;
    border-bottom: 1px solid rgba(127, 127, 127, 0.25);
    background: rgba(127, 127, 127, 0.04);
  }

  .tab {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 6px 6px 12px;
    max-width: 240px;
    border-right: 1px solid rgba(127, 127, 127, 0.2);
    font-size: 0.83rem;
    cursor: pointer;
    user-select: none;
  }

  .tab.active {
    background: rgba(127, 127, 127, 0.1);
  }

  .tab.dirty .tab-name {
    font-weight: 600;
  }

  .tab-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .dot {
    color: #eab308;
    font-size: 0.7rem;
  }

  .warn {
    color: #eab308;
    font-size: 0.75rem;
  }

  .err {
    color: #dc2626;
    font-size: 0.75rem;
  }

  .tab-close {
    border: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    border-radius: 4px;
    padding: 2px 5px;
    font-size: 10px;
    opacity: 0.55;
  }

  .tab-close:hover {
    opacity: 1;
    background: rgba(127, 127, 127, 0.25);
  }

  .add {
    border: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 16px;
    padding: 0 12px;
    border-radius: 6px;
    margin: 3px 4px;
  }

  .add:hover {
    background: rgba(127, 127, 127, 0.15);
  }
</style>
