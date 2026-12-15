<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { createEventDispatcher } from "svelte";

  import {
    buildSearchRegex,
    getSearchState,
    moveActive,
    replaceAll,
    replaceCurrent,
    setSearch,
  } from "$lib/utils/search";

  interface Props {
    editor: Editor;
    /** Show the replace row (opened via Ctrl/Cmd+H). */
    replace: boolean;
  }

  let { editor, replace }: Props = $props();
  const dispatch = createEventDispatcher<{ close: void }>();

  let query = $state("");
  let replacement = $state("");
  let caseSensitive = $state(false);
  let useRegex = $state(false);
  let wholeWord = $state(false);

  let queryEl: HTMLInputElement | undefined = $state();
  let replaceEl: HTMLInputElement | undefined = $state();

  // Reactive mirror of the plugin state (PM transactions are not tracked
  // by Svelte, so the "transaction" event is the bridge).
  let matchCount = $state(0);
  let activeIndex = $state(-1);
  $effect(() => {
    const handler = () => {
      const s = getSearchState(editor);
      matchCount = s.matches.length;
      activeIndex = s.active;
    };
    editor.on("transaction", handler);
    return () => {
      editor.off("transaction", handler);
    };
  });

  const invalidRegex = $derived(
    useRegex &&
      query.length > 0 &&
      buildSearchRegex({ query, caseSensitive, regex: true, wholeWord }) === null,
  );

  // Push the query into the plugin (debounced) while the bar is open.
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    const q = query;
    const cs = caseSensitive;
    const rx = useRegex;
    const ww = wholeWord;
    if (!q) {
      setSearch(editor, { query: "" });
      return;
    }
    pushTimer = setTimeout(() => {
      pushTimer = null;
      setSearch(editor, { query: q, caseSensitive: cs, regex: rx, wholeWord: ww });
    }, 120);
    return () => {
      if (pushTimer) {
        clearTimeout(pushTimer);
        pushTimer = null;
      }
    };
  });

  // Focus the query field on open (or the replace field when toggled on).
  $effect(() => {
    (replace ? replaceEl : queryEl)?.focus();
  });

  function close(): void {
    setSearch(editor, { query: "" }); // clear decorations
    dispatch("close");
    editor.commands.focus();
  }

  /** Keys while a search input is focused. Enter/Shift+Enter move between
   *  matches; Tab keeps its native role so keyboard users can still reach
   *  the Replace / All buttons (P8 review P3-6). */
  function onInputKeyDown(e: KeyboardEvent): void {
    if (e.key === "Enter") {
      e.preventDefault();
      moveActive(editor, e.shiftKey ? -1 : 1);
    }
  }

  /** Esc closes the bar from anywhere (while it is open). */
  function onWindowKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  }

  $effect(() => () => {
    // Clear decorations on unmount (tab close / switch). The editor may
    // already be destroyed: on last-tab-close Svelte unmounts
    // MarkdownEditor (which nulls the bound `tipTap`) before SearchBar.
    if (query && editor && !editor.isDestroyed) setSearch(editor, { query: "" });
    if (pushTimer) clearTimeout(pushTimer);
  });
</script>

<svelte:window onkeydown={onWindowKeyDown} />
<div class="searchbar" role="search">
  <input
    bind:this={queryEl}
    bind:value={query}
    type="text"
    placeholder="Find"
    aria-label="Find"
    autocomplete="off"
    spellcheck="false"
    onkeydown={onInputKeyDown}
  />
  <span class="count" class:invalid={invalidRegex} aria-live="polite">
    {#if invalidRegex}Invalid regex
    {:else if matchCount === 0}{query ? "No results" : "—"}
    {:else}{activeIndex + 1} / {matchCount}
    {/if}
  </span>
  <button title="Previous match (Shift+Enter)" onclick={() => moveActive(editor, -1)}>↑</button>
  <button title="Next match (Enter)" onclick={() => moveActive(editor, 1)}>↓</button>

  <button
    class="opt"
    class:on={caseSensitive}
    title="Match case"
    aria-pressed={caseSensitive}
    onclick={() => (caseSensitive = !caseSensitive)}>Aa</button
  >
  <button
    class="opt"
    class:on={useRegex}
    title="Regular expression"
    aria-pressed={useRegex}
    onclick={() => (useRegex = !useRegex)}>.*</button
  >
  <button
    class="opt"
    class:on={wholeWord}
    title="Whole word"
    aria-pressed={wholeWord}
    onclick={() => (wholeWord = !wholeWord)}>ab</button
  >

  {#if replace}
    <input
      bind:this={replaceEl}
      bind:value={replacement}
      type="text"
      placeholder="Replace with"
      aria-label="Replace with"
      autocomplete="off"
      spellcheck="false"
      onkeydown={onInputKeyDown}
    />
    <button class="action" onclick={() => replaceCurrent(editor, replacement)}>Replace</button>
    <button class="action" onclick={() => replaceAll(editor, replacement)}>All</button>
  {/if}

  <button class="close" title="Close (Esc)" aria-label="Close search" onclick={close}>✕</button>
</div>

<style>
  .searchbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    margin: 0 0 4px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-raised);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12);
  }

  input[type="text"] {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    padding: 4px 8px;
    font-size: 0.85rem;
    width: 180px;
    outline: none;
  }

  input[type="text"]:focus {
    border-color: var(--accent);
  }

  .count {
    font-size: 0.78rem;
    opacity: 0.7;
    min-width: 52px;
    text-align: center;
    white-space: nowrap;
  }

  .count.invalid {
    color: var(--error);
    opacity: 1;
  }

  button {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-panel);
    color: var(--text);
    padding: 4px 8px;
    font-size: 0.82rem;
    cursor: pointer;
  }

  button:hover {
    border-color: var(--accent);
  }

  .opt {
    min-width: 30px;
    font-size: 0.75rem;
  }

  .opt.on {
    border-color: var(--accent);
    color: var(--accent);
  }

  .action {
    font-size: 0.78rem;
  }

  .close {
    margin-left: auto;
  }
</style>
