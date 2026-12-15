<script lang="ts">
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
  import {
    getEffectiveTheme,
    renderMermaid,
    subscribeToTheme,
    type AppTheme,
  } from "$lib/utils/mermaid";
  import { escapeHtml } from "$lib/tiptap/utils/escape";
  import { SettingsStore } from "$lib/stores/settings.svelte";
  import { MERMAID_UPDATED_EVENT, type MermaidPreviewPayload } from "$lib/utils/mermaid-window";

  /**
   * Full-screen read-only mermaid preview.
   *
   * Renders the payload from the main window (src-tauri/src/mermaid.rs) as a
   * large, centered SVG. The initial payload is pulled on mount (race-free);
   * subsequent clicks in the main window push updates via the
   * "mermaid-updated" event. Double-clicking a diagram still opens the edit
   * dialog in the MAIN window — this view is read-only by design.
   */

  const settings = new SettingsStore();

  let host = $state<HTMLElement | null>(null);
  let source = $state("");
  let theme = $state<AppTheme>(getEffectiveTheme());
  let renderToken = 0;

  // The settings store is the only writer of <html data-theme>; theme changes
  // (e.g. a system theme flip) re-render the diagram via the subscriber.
  $effect(() => {
    const unsubscribe = subscribeToTheme(() => (theme = getEffectiveTheme()));
    return () => unsubscribe();
  });

  $effect(() => {
    void theme;
    const el = host;
    const current = source;
    if (!el) return;
    const token = ++renderToken;

    if (!current.trim()) {
      el.innerHTML = '<div class="mermaid-empty">No diagram to display</div>';
      return;
    }

    el.innerHTML = '<div class="mermaid-loading">Rendering diagram…</div>';
    void (async () => {
      try {
        const svg = await renderMermaid(current, theme);
        if (token !== renderToken) return;
        el.innerHTML = svg === "" ? '<div class="mermaid-empty">Empty diagram</div>' : svg;
      } catch (err) {
        if (token !== renderToken) return;
        el.innerHTML =
          `<div class="mermaid-error"><strong>Mermaid syntax error</strong>` +
          `<pre>${escapeHtml(String(err))}</pre></div>`;
      }
    })();
  });

  onMount(() => {
    void settings.load();

    const unlistenPromise = listen<MermaidPreviewPayload>(MERMAID_UPDATED_EVENT, (e) => {
      const next = e.payload?.source;
      if (typeof next === "string") source = next;
    });

    void invoke<MermaidPreviewPayload | null>("get_mermaid_preview")
      .then((payload) => {
        if (payload?.source) source = payload.source;
      })
      .catch((e) => {
        // Non-Tauri environment (tests, plain browser): stay on the placeholder.
        console.error("get_mermaid_preview failed:", e);
      });

    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      try {
        void getCurrentWebviewWindow().close();
      } catch {
        // Non-Tauri environment (e.g. vite dev in a browser tab): Esc is a no-op.
      }
    };
    window.addEventListener("keydown", onKeydown);

    return () => {
      window.removeEventListener("keydown", onKeydown);
      settings.destroy();
      void unlistenPromise.then((unlisten) => unlisten());
    };
  });
</script>

<div class="canvas" role="region" aria-label="Mermaid diagram preview">
  <div class="inner" bind:this={host}></div>
</div>

<style>
  /* Full viewport, above the layout chrome (the layout renders children
     directly — no sidebar). */
  .canvas {
    position: fixed;
    inset: 0;
    background: var(--bg);
    padding: 2rem;
    box-sizing: border-box;
    overflow: auto;
    text-align: center;
  }

  .inner {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }

  /* Same sizing rule as the editor: the SVG fills the available width
     (preserving the viewBox aspect ratio) and may scroll vertically for
     tall diagrams. */
  :global(.inner svg) {
    display: inline-block;
    max-width: 100%;
    height: auto;
  }

  :global(.mermaid-loading),
  :global(.mermaid-empty) {
    color: rgba(127, 127, 127, 0.7);
    font-style: italic;
    font-size: 1.1rem;
  }

  :global(.mermaid-error) {
    color: var(--error, #dc2626);
    border: 1px solid rgba(220, 38, 38, 0.3);
    border-radius: 6px;
    padding: 0.6em 0.8em;
    max-width: 100%;
  }

  :global(.mermaid-error pre) {
    margin: 0.5em 0 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.9rem;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
