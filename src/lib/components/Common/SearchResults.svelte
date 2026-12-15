<script lang="ts">
  import { RESULT_LIMIT, SearchStore } from "$lib/stores/search.svelte";

  interface Props {
    store: SearchStore;
    onOpenFile: (path: string) => void;
  }

  let { store, onOpenFile }: Props = $props();

  let listEl: HTMLElement | undefined = $state();

  const listId = "nibwell-search-list";

  // Scroll the selected row into view whenever it changes. Svelte 5 effects
  // run after DOM updates, so [data-selected='true'] already reflects the
  // new selectedIndex when this fires.
  $effect(() => {
    const _ = store.selectedIndex; // reactive dependency
    listEl?.querySelector<HTMLElement>("[data-selected='true']")?.scrollIntoView({
      block: "nearest",
    });
  });

  function openResult(index: number): void {
    const result = store.results[index];
    if (!result) return;
    store.setQuery("");
    onOpenFile(result.path);
  }

  /** Split a snippet into plain / matched segments (client-side
   *  highlighting). Rendering segments as text nodes (instead of an
   *  {@html} string) keeps file content inert — no XSS from file content. */
  function snippetParts(snippet: string, query: string): { text: string; term: boolean }[] {
    const terms = query.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [{ text: snippet, term: false }];
    const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(`(${escaped.join("|")})`, "gi");
    const parts: { text: string; term: boolean }[] = [];
    let last = 0;
    for (const m of snippet.matchAll(re)) {
      const idx = m.index ?? 0;
      if (idx > last) parts.push({ text: snippet.slice(last, idx), term: false });
      parts.push({ text: m[0], term: true });
      last = idx + m[0].length;
    }
    if (last < snippet.length) parts.push({ text: snippet.slice(last), term: false });
    return parts;
  }

  function matchIcon(kind: string): string {
    switch (kind) {
      case "name":
        return "📄";
      case "path":
        return "📁";
      case "content":
        return "🔍";
      default:
        return "📄";
    }
  }

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
</script>

<!-- onmousedown preventDefault on the container prevents the bar input
     from blurring when the user clicks a result or scrolls the list. -->
<div
  class="search-results"
  role="listbox"
  id={listId}
  tabindex="-1"
  bind:this={listEl}
  onmousedown={(e) => e.preventDefault()}
>
  {#if store.indexBuilding}
    <div class="message" role="status">
      Building search index… {store.progress?.scanned ?? 0} files scanned
      {#if store.progress?.currentDir}
        ({store.progress.currentDir})
      {/if}
    </div>
  {:else if store.unavailable || (!store.indexReady && !store.indexBuilding)}
    <div class="message">
      Search index is not ready{store.progress?.errorMessage
        ? `: ${store.progress.errorMessage}`
        : ""}.
      <button class="link-btn" onclick={() => store.reindex()}>Re-index</button>
    </div>
  {:else if store.searching}
    <div class="message">Searching…</div>
  {:else if store.results.length === 0}
    <div class="message">No results found for “{store.query}”</div>
  {:else}
    {#if store.results.length >= RESULT_LIMIT}
      <div class="result-cap">Showing top {RESULT_LIMIT} results</div>
    {/if}
    <div class="results" role="presentation">
      {#each store.results as result, i (result.path)}
        <button
          class="result-row"
          class:selected={store.selectedIndex === i}
          data-selected={store.selectedIndex === i}
          id={`search-opt-${i}`}
          role="option"
          aria-selected={store.selectedIndex === i}
          onclick={() => openResult(i)}
        >
          <div class="result-header">
            <span class="match-icon" aria-hidden="true">{matchIcon(result.matchKind)}</span>
            <span class="result-name">{result.name}</span>
            <span class="result-path">{result.path}</span>
          </div>
          {#if result.snippet}
            <div class="result-snippet">
              <span class="line-num">L{result.line}:</span>
              {#each snippetParts(result.snippet, store.query) as part, j (j)}
                {#if part.term}<mark>{part.text}</mark>{:else}{part.text}{/if}
              {/each}
            </div>
          {/if}
          <span class="result-meta">{formatSize(result.size)}</span>
        </button>
      {/each}
    </div>
    {#if store.progress && store.progress.totalIndexed > 0}
      <div class="result-footer">
        {store.progress.totalIndexed} files indexed
      </div>
    {/if}
  {/if}
</div>

<style>
  /* Floating dropdown — no dimmed backdrop (non-modal). The box starts
     below the bar (top: var(--search-bar-h)) and floats above the editor. */
  .search-results {
    position: absolute;
    top: var(--search-bar-h, 41px);
    left: 50%;
    transform: translateX(-50%);
    width: min(640px, 85%);
    max-height: 60%;
    z-index: 100;
    display: flex;
    flex-direction: column;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25);
    overflow: hidden;
  }

  .message {
    padding: 24px 14px;
    text-align: center;
    opacity: 0.6;
    font-size: 0.88rem;
  }

  .result-cap {
    padding: 6px 8px;
    font-size: 0.72rem;
    opacity: 0.5;
    text-align: center;
    flex: 0 0 auto;
  }

  .results {
    overflow-y: auto;
    padding: 6px;
  }

  .result-row {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    padding: 8px 10px;
    cursor: pointer;
    text-align: left;
  }

  .result-row:hover {
    background: var(--bg-panel);
  }

  .result-row.selected {
    background: var(--bg-panel);
    outline: 1px solid var(--border);
  }

  .result-header {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .match-icon {
    font-size: 0.85rem;
    flex: 0 0 auto;
  }

  .result-name {
    font-size: 0.88rem;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .result-path {
    font-size: 0.72rem;
    opacity: 0.5;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
  }

  .result-snippet {
    font-size: 0.78rem;
    opacity: 0.8;
    font-family: monospace;
    white-space: pre-wrap;
    word-break: break-word;
    padding-left: 22px;
  }

  .result-snippet :global(mark) {
    background: rgba(255, 220, 0, 0.3);
    border-radius: 2px;
  }

  .line-num {
    opacity: 0.5;
    margin-right: 4px;
  }

  .result-meta {
    font-size: 0.7rem;
    opacity: 0.4;
    padding-left: 22px;
  }

  .link-btn {
    background: none;
    border: none;
    color: var(--accent, #4a9);
    cursor: pointer;
    text-decoration: underline;
    font-size: inherit;
  }

  .result-footer {
    padding: 6px 14px;
    border-top: 1px solid var(--border);
    font-size: 0.72rem;
    opacity: 0.5;
    flex: 0 0 auto;
  }
</style>
