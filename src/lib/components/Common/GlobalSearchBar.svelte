<script lang="ts">
  import { SearchStore } from "$lib/stores/search.svelte";

  interface Props {
    store: SearchStore;
    onOpenFile: (path: string) => void;
  }

  let { store, onOpenFile }: Props = $props();

  let inputEl: HTMLInputElement | undefined = $state();

  // Focus the input when requested (Ctrl+Shift+F). The guard prevents
  // auto-focusing on mount (focusRequest starts at 0).
  $effect(() => {
    if (store.focusRequest > 0) {
      inputEl?.focus();
      inputEl?.select();
    }
  });

  const listId = "nibwell-search-list";
  const activeOptionId = $derived(
    store.overlayVisible && store.results[store.selectedIndex]
      ? `search-opt-${store.selectedIndex}`
      : undefined,
  );

  function onInputKeyDown(e: KeyboardEvent): void {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      store.moveSelection(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      store.moveSelection(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const result = store.selectedResult;
      if (result) {
        store.setQuery("");
        onOpenFile(result.path);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      store.setQuery("");
    }
  }
</script>

<div class="search-bar">
  <span class="search-icon" aria-hidden="true">🔎</span>
  <input
    bind:this={inputEl}
    value={store.query}
    oninput={(e) => store.setQuery(e.currentTarget.value)}
    onfocus={() => (store.focused = true)}
    onblur={() => (store.focused = false)}
    type="text"
    placeholder="Search all .md and .txt files…"
    aria-label="Global search"
    role="combobox"
    aria-expanded={store.overlayVisible}
    aria-controls={store.overlayVisible ? listId : undefined}
    aria-activedescendant={activeOptionId}
    autocomplete="off"
    spellcheck="false"
    onkeydown={onInputKeyDown}
  />
  {#if store.searching}
    <span class="status" aria-label="Searching">…</span>
  {:else if store.indexBuilding}
    <span class="status" role="status">
      Indexing {store.progress?.scanned ?? 0}…
    </span>
  {/if}
</div>

<style>
  .search-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px;
    height: var(--search-bar-h, 41px);
    flex: 0 0 auto;
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border);
    position: relative;
    z-index: 101;
  }

  .search-icon {
    font-size: 0.9rem;
    opacity: 0.5;
    flex: 0 0 auto;
  }

  input[type="text"] {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    color: var(--text);
    font-size: 0.88rem;
    outline: none;
  }

  input::placeholder {
    opacity: 0.4;
  }

  .status {
    flex: 0 0 auto;
    font-size: 0.72rem;
    opacity: 0.5;
    white-space: nowrap;
  }
</style>
