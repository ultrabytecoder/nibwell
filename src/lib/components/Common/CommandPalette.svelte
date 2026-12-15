<script lang="ts">
  import { createEventDispatcher } from "svelte";

  import { fuzzyFilter, type FuzzyHit } from "$lib/utils/fuzzy";
  import { trapFocus } from "$lib/utils/focus-trap";

  export interface PaletteCommand {
    id: string;
    label: string;
    category: string;
    /** Shortcut shown on the right (e.g. "Ctrl+S"). */
    keys?: string;
    /** Greyed out and not runnable. */
    disabled?: boolean;
    run: () => void;
  }

  interface Props {
    commands: PaletteCommand[];
  }

  let { commands }: Props = $props();
  const dispatch = createEventDispatcher<{ close: void }>();

  let query = $state("");
  let selected = $state(0);
  let inputEl: HTMLInputElement | undefined = $state();
  let listEl: HTMLElement | undefined = $state();

  const hits = $derived(fuzzyFilter(query, commands, (c) => c.label));

  // Reset the selection to the top result on every query change (a fresh
  // query means the user re-navigates from the top). The `!== undefined`
  // read is how `query` is tracked under eslint's no-unused-expressions —
  // a string is never actually undefined, the condition is always true.
  $effect(() => {
    if (query !== undefined) selected = 0;
  });

  $effect(() => {
    inputEl?.focus();
  });

  // a11y combobox wiring (P8 review P3-5): the input announces the
  // highlighted option via aria-activedescendant as the user navigates.
  const listId = "nibwell-palette-list";
  const activeOptionId = $derived(hits[selected] ? `palette-opt-${selected}` : undefined);

  interface Group {
    category: string;
    items: { hit: FuzzyHit<PaletteCommand>; index: number }[];
  }

  const groups = $derived.by<Group[]>(() => {
    const g: Group[] = [];
    hits.forEach((hit, index) => {
      const last = g[g.length - 1];
      if (last && last.category === hit.item.category) last.items.push({ hit, index });
      else g.push({ category: hit.item.category, items: [{ hit, index }] });
    });
    return g;
  });

  function run(index: number): void {
    const h = hits[index];
    if (!h || h.item.disabled) return;
    dispatch("close");
    h.item.run();
  }

  function scrollSelectedIntoView(): void {
    listEl?.querySelector<HTMLElement>("[data-selected='true']")?.scrollIntoView({
      block: "nearest",
    });
  }

  /** Keys while the query input is focused (input is interactive). */
  function onInputKeyDown(e: KeyboardEvent): void {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (hits.length) {
        selected = Math.min(selected + 1, hits.length - 1);
        scrollSelectedIntoView();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) {
        selected = Math.max(selected - 1, 0);
        scrollSelectedIntoView();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(selected);
    }
  }

  /** Esc closes the palette from anywhere (while it is open). */
  function onWindowKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      dispatch("close");
    }
  }
</script>

<svelte:window onkeydown={onWindowKeyDown} />
<div
  class="palette"
  role="dialog"
  aria-modal="true"
  aria-label="Command palette"
  tabindex="-1"
  use:trapFocus
>
  <input
    bind:this={inputEl}
    bind:value={query}
    type="text"
    placeholder="Type a command…"
    aria-label="Command"
    role="combobox"
    aria-expanded="true"
    aria-controls={listId}
    aria-activedescendant={activeOptionId}
    autocomplete="off"
    spellcheck="false"
    onkeydown={onInputKeyDown}
  />
  {#if hits.length === 0}
    <div class="empty">No matching commands</div>
  {:else}
    <div class="list" bind:this={listEl} id={listId} role="listbox">
      {#each groups as group}
        <div class="category">{group.category}</div>
        {#each group.items as { hit, index } (hit.item.id)}
          <button
            class="row"
            class:selected={selected === index}
            class:disabled={hit.item.disabled}
            data-selected={selected === index}
            id={`palette-opt-${index}`}
            role="option"
            aria-selected={selected === index}
            disabled={hit.item.disabled}
            onmousedown={(e) => e.preventDefault()}
            onclick={() => run(index)}
          >
            <span class="label">{hit.item.label}</span>
            {#if hit.item.keys}<span class="keys">{hit.item.keys}</span>{/if}
          </button>
        {/each}
      {/each}
    </div>
  {/if}
</div>

<style>
  .palette {
    position: absolute;
    top: 12%;
    left: 50%;
    transform: translateX(-50%);
    width: min(560px, 80%);
    max-height: 60%;
    display: flex;
    flex-direction: column;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25);
    z-index: 50;
    overflow: hidden;
  }

  input[type="text"] {
    border: none;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--text);
    padding: 12px 14px;
    font-size: 0.95rem;
    outline: none;
  }

  .empty {
    padding: 18px 14px;
    text-align: center;
    opacity: 0.6;
    font-size: 0.88rem;
  }

  .list {
    overflow-y: auto;
    padding: 6px;
  }

  .category {
    padding: 8px 8px 3px;
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    opacity: 0.55;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    padding: 7px 10px;
    font-size: 0.88rem;
    cursor: pointer;
    text-align: left;
  }

  .row:hover {
    background: var(--bg-panel);
  }

  .row.selected {
    background: var(--bg-panel);
    outline: 1px solid var(--border);
  }

  .row.disabled {
    opacity: 0.45;
    cursor: default;
  }

  .keys {
    font-size: 0.74rem;
    opacity: 0.6;
    white-space: nowrap;
  }
</style>
