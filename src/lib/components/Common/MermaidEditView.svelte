<script lang="ts">
  /**
   * Full-window mermaid edit view.
   *
   * A wide split view (source on the left, live-rendered preview on the
   * right) intended to render inside the `/mermaid-edit` child window. The
   * draft lives here as a single local $state — the preview rendering,
   * debounce and dirty tracking stay self-contained; the native window
   * lifecycle (CloseRequested interception, native dirty-confirm, destroy)
   * lives in the route, which wires the callbacks.
   *
   * The preview re-renders debounced (300 ms) on each keystroke and
   * immediately on mount, so a slow render can never overwrite a newer draft
   * (monotonic render token) or land after the window closed (cleanup
   * invalidates). The preview area is `inert` — the SVG may contain
   * click-callback links, but it is read-only here and focus must cycle
   * textarea → Cancel → Save.
   */
  import { trapFocus } from "$lib/utils/focus-trap";
  import {
    getEffectiveTheme,
    renderMermaid,
    subscribeToTheme,
    type AppTheme,
  } from "$lib/utils/mermaid";

  interface Props {
    /** The committed node value the draft starts from. */
    initialSource: string;
    /** Called on every user-visible change to the unsaved draft. */
    onDirtyChange?: (dirty: boolean) => void;
    /** Called when Save is pressed with the draft as the argument. */
    onSave: (source: string) => void | Promise<void>;
    /** Called on Cancel / Esc / OS-close. */
    onCancel: () => void | Promise<void>;
    /** A banner shown above the preview (null = hidden). */
    notice?: string | null;
    /** True while a save is in flight — the Save button is disabled. */
    saving?: boolean;
  }

  let {
    initialSource,
    onDirtyChange,
    onSave,
    onCancel,
    notice = null,
    saving = false,
  }: Props = $props();

  // The draft is seeded once per mount (remount via {#key} on reload).
  // svelte-ignore state_referenced_locally
  let draft = $state(initialSource);

  let theme = $state<AppTheme>(getEffectiveTheme());
  let status = $state<"loading" | "ok" | "empty" | "error">("loading");
  let error = $state("");
  let dimmed = $state(false);
  let previewHtml = $state("");
  let previewEl = $state<HTMLElement | null>(null);

  const renderToken = { value: 0 };
  let firstRender = true;

  $effect(() => subscribeToTheme(() => (theme = getEffectiveTheme())));

  async function render(source: string, token: number, themeAtRender: AppTheme): Promise<void> {
    if (!source.trim()) {
      if (token !== renderToken.value) return;
      status = "empty";
      error = "";
      previewHtml = "";
      dimmed = false;
      return;
    }
    try {
      const svg = await renderMermaid(source, themeAtRender);
      if (token !== renderToken.value) return;
      if (svg === "") {
        status = "empty";
        error = "";
        previewHtml = "";
        dimmed = false;
      } else {
        status = "ok";
        error = "";
        previewHtml = svg;
        dimmed = false;
      }
    } catch (err) {
      if (token !== renderToken.value) return;
      error = err instanceof Error ? err.message : String(err);
      if (previewHtml === "") {
        // Nothing to fall back to — show the error state immediately.
        status = "error";
        dimmed = false;
      } else {
        // Keep the last valid SVG, dimmed, with the parser error alongside.
        status = "ok";
        dimmed = true;
      }
    }
  }

  $effect(() => {
    const src = draft;
    const token = ++renderToken.value;
    const delay = firstRender ? 0 : 300;
    firstRender = false;
    const themeAtRender = theme;
    const timer = setTimeout(() => void render(src, token, themeAtRender), delay);
    return () => {
      clearTimeout(timer);
      renderToken.value++; // discard any in-flight render tied to this run
    };
  });

  // Emit dirty flips so the parent can refuse to overwrite unsaved work.
  let lastEmittedDirty = false;
  $effect(() => {
    const d = draft !== initialSource;
    if (d === lastEmittedDirty) return;
    lastEmittedDirty = d;
    onDirtyChange?.(d);
  });

  // Normalize the root <svg> so it scales to the pane.
  $effect(() => {
    void previewHtml;
    const svg = previewEl?.querySelector("svg");
    if (!svg) return;
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.style.maxWidth = "100%";
    svg.style.maxHeight = "100%";
  });

  function onSubmit(e: Event) {
    e.preventDefault();
    void onSave(draft);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") void onCancel();
    // Ctrl/Cmd+Enter submits (plain Enter inserts a line break).
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) onSubmit(e);
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="shell" use:trapFocus={{ initial: "textarea" }}>
  {#if notice}
    <p class="notice" role="alert">{notice}</p>
  {/if}
  <div class="body">
    <textarea bind:value={draft} aria-label="Mermaid source" spellcheck="false"></textarea>
    <div class="preview">
      {#if status === "loading"}
        <div class="mermaid-loading">Rendering diagram…</div>
      {:else if status === "empty"}
        <div class="mermaid-empty">Empty diagram</div>
      {:else if status === "error"}
        <div class="mermaid-error" role="alert">
          <strong>Mermaid syntax error</strong>
          <pre>{error}</pre>
        </div>
      {:else}
        <div class="svg-host" inert aria-hidden="true" bind:this={previewEl}>
          <!-- eslint-disable-next-line svelte/no-at-html-tags (rendered by mermaid, securityLevel "strict") -->
          <div class="diagram" class:dimmed>{@html previewHtml}</div>
        </div>
        {#if dimmed && error}
          <div class="preview-error" role="alert">{error}</div>
        {/if}
      {/if}
    </div>
  </div>
  <p class="hint">Ctrl/Cmd+Enter saves · Esc cancels</p>
  <div class="actions">
    <button type="button" onclick={() => void onCancel()}>Cancel</button>
    <button type="button" class="primary" disabled={saving} onclick={() => void onSave(draft)}>
      {saving ? "Saving…" : "Save"}
    </button>
  </div>
</div>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    height: 100vh;
    box-sizing: border-box;
    padding: 1.25rem;
  }

  .notice {
    margin: 0;
    padding: 0.55em 0.8em;
    border: 1px solid rgba(220, 38, 38, 0.35);
    border-radius: 8px;
    background: rgba(220, 38, 38, 0.08);
    color: var(--error, #dc2626);
    font-size: 0.88rem;
    flex: 0 0 auto;
  }

  .body {
    display: grid;
    grid-template-columns: minmax(320px, 1fr) minmax(320px, 1fr);
    gap: 1rem;
    flex: 1 1 auto;
    min-height: 0;
  }

  textarea {
    width: 100%;
    height: 100%;
    padding: 0.9em 1em;
    border: 1px solid var(--border, rgba(0, 0, 0, 0.15));
    border-radius: 10px;
    background: var(--bg-elevated, transparent);
    color: inherit;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.86rem;
    line-height: 1.5;
    resize: none;
    box-sizing: border-box;
  }

  textarea:focus-visible {
    outline: 2px solid var(--accent, #3b82f6);
    outline-offset: 2px;
  }

  .preview {
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--border, rgba(0, 0, 0, 0.15));
    border-radius: 10px;
    background: var(--bg-elevated, transparent);
    overflow: auto;
    min-height: 0;
    box-sizing: border-box;
    padding: 1rem;
  }

  .svg-host {
    width: 100%;
    height: 100%;
    min-height: 120px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: auto;
  }

  .diagram {
    display: flex;
    align-items: center;
    justify-content: center;
    max-width: 100%;
    max-height: 100%;
    overflow: auto;
  }

  .diagram :global(svg) {
    max-width: 100%;
    max-height: 100%;
  }

  .diagram.dimmed :global(svg) {
    opacity: 0.65;
  }

  :global(.mermaid-loading),
  :global(.mermaid-empty) {
    color: rgba(127, 127, 127, 0.7);
    font-style: italic;
    font-size: 0.95rem;
    margin: auto;
  }

  :global(.mermaid-error) {
    color: var(--error, #dc2626);
    border: 1px solid rgba(220, 38, 38, 0.3);
    border-radius: 6px;
    padding: 0.6em 0.8em;
    max-width: 100%;
    margin: auto;
  }

  :global(.mermaid-error pre) {
    margin: 0.5em 0 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.9rem;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .preview-error {
    margin: 0.75rem auto 0;
    padding: 0.45em 0.8em;
    background: rgba(220, 38, 38, 0.12);
    border-radius: 6px;
    color: var(--error, #dc2626);
    font-size: 0.85em;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .hint {
    margin: 0;
    font-size: 0.78rem;
    opacity: 0.65;
    flex: 0 0 auto;
  }

  .actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    flex: 0 0 auto;
  }

  button {
    border: 1px solid var(--border, rgba(0, 0, 0, 0.15));
    background: transparent;
    color: inherit;
    padding: 6px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 0.85rem;
  }

  .actions button.primary {
    background: var(--accent, #3b82f6);
    border-color: var(--accent, #3b82f6);
    color: #fff;
  }

  button:hover {
    filter: brightness(1.08);
  }

  @media (max-width: 900px) {
    .body {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(140px, 1fr) minmax(140px, 1fr);
    }
  }
</style>
