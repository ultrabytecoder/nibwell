<script lang="ts">
  interface Props {
    /** LF-normalized content (SessionStore is the source of truth). */
    content: string;
    /** Settings: how many spaces the Tab key inserts (and tab display width). */
    tabSize?: number;
    /** Called with the new text on every user edit. */
    onUpdate?: (text: string) => void;
  }

  let { content, tabSize = 4, onUpdate }: Props = $props();

  let el = $state<HTMLTextAreaElement | null>(null);
  /** Last value this component pushed into the textarea. Breaks the
   *  reactive loop: user types → onInput sets lastPushed → onUpdate →
   *  content prop updates to the same value → $effect fires → no-op. */
  let lastPushed = $state("");

  // Sync external content changes (initial mount, tab switch, external file
  // reload via rev bump, conflict resolution) into the textarea without
  // disrupting the user's cursor.
  $effect(() => {
    const c = content;
    if (!el) return;
    if (c !== lastPushed) {
      const pos = Math.min(el.selectionStart ?? 0, c.length);
      const end = Math.min(el.selectionEnd ?? 0, c.length);
      el.value = c;
      lastPushed = c;
      el.setSelectionRange(pos, end);
    }
  });

  function onInput(): void {
    if (!el) return;
    lastPushed = el.value;
    onUpdate?.(el.value);
  }

  /** Tab inserts `tabSize` spaces instead of moving focus. Shift+Tab and
   *  everything else passes through (browser default). */
  function onKeydown(e: KeyboardEvent): void {
    if (e.key !== "Tab" || e.shiftKey || !el) return;
    e.preventDefault();
    el.setRangeText(" ".repeat(tabSize), el.selectionStart ?? 0, el.selectionEnd ?? 0, "end");
    lastPushed = el.value;
    onUpdate?.(el.value);
  }
</script>

<textarea
  bind:this={el}
  oninput={onInput}
  onkeydown={onKeydown}
  class="text-editor"
  spellcheck="false"
  autocomplete="off"
  autocapitalize="off"></textarea>

<style>
  .text-editor {
    flex: 1;
    min-height: 0;
    width: 100%;
    resize: none;
    border: none;
    outline: none;
    padding: 1.5rem 2rem 4rem;
    /* Plain-text files are code/config: monospace regardless of the
       Markdown font preference. */
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: var(--editor-font-size, 15px);
    tab-size: var(--tab-size, 4);
    line-height: 1.6;
    background: var(--bg);
    color: var(--text);
    /* No soft wrap: long lines (logs, minified data) scroll horizontally. */
    white-space: pre;
    overflow: auto;
  }
</style>
