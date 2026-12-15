<script lang="ts">
  import { renderMarkdown } from "$lib/utils/markdown";
  import {
    decodeMermaidSource,
    getEffectiveTheme,
    renderMermaid,
    subscribeToTheme,
  } from "$lib/utils/mermaid";
  import { escapeHtml } from "$lib/tiptap/utils/escape";
  import { openMermaidWindow } from "$lib/utils/mermaid-window";
  import { openMermaidContextMenu } from "$lib/stores/mermaid-context-menu.svelte";
  import { pluginRegistry } from "$lib/plugins/registry.svelte";

  interface Props {
    content: string;
  }

  let { content }: Props = $props();

  // Styles for rendered content live in src/markdown.css (global).
  const html = $derived(renderMarkdown(content));

  let host = $state<HTMLElement | null>(null);
  let theme = $state(getEffectiveTheme());
  let renderToken = 0;

  // Theme changes (settings store → setAppTheme) retrigger the fill effect.
  $effect(() => subscribeToTheme(() => (theme = getEffectiveTheme())));

  /**
   * Render-state stamp for a placeholder. Only "ok" diagrams are interactive
   * (click / Enter opens the full-size preview); "pending" is stamped at the
   * start of every batch so a stale "ok" can never linger mid-render.
   */
  function setViewerState(p: HTMLElement, state: "pending" | "ok" | "empty" | "error"): void {
    p.dataset.state = state;
    if (state === "ok") {
      // role="group" (not "button") so links inside the diagram (mermaid
      // click-callbacks) keep their semantics for assistive tech.
      p.tabIndex = 0;
      p.setAttribute("role", "group");
      p.setAttribute("aria-label", "Mermaid diagram — press Enter to open full-size");
    } else {
      p.removeAttribute("tabindex");
      p.removeAttribute("role");
      p.removeAttribute("aria-label");
    }
  }

  // Mermaid placeholders are filled after the HTML lands in the DOM —
  // renderMarkdown stays pure. Diagrams render sequentially (mermaid.render
  // mutates global state; concurrent calls can collide). A render token
  // abandons an in-flight batch when the content or theme changes.
  $effect(() => {
    void html;
    void theme;
    const el = host;
    if (!el) return;
    const placeholders = el.querySelectorAll<HTMLElement>(".mermaid-viewer");
    if (placeholders.length === 0) return;
    const token = ++renderToken;

    // Synchronous (before any await): a stale "ok" from the previous batch
    // must not make a mid-render diagram clickable.
    for (const p of placeholders) setViewerState(p, "pending");

    void (async () => {
      for (const p of placeholders) {
        if (token !== renderToken) return;
        const source = decodeMermaidSource(p.getAttribute("data-source") ?? "");
        try {
          const svg = await renderMermaid(source, theme);
          if (token !== renderToken) return;
          setViewerState(p, svg === "" ? "empty" : "ok");
          p.innerHTML = svg === "" ? '<div class="mermaid-empty">Empty diagram</div>' : svg;
        } catch (err) {
          if (token !== renderToken) return;
          setViewerState(p, "error");
          p.innerHTML =
            `<div class="mermaid-error"><strong>Mermaid syntax error</strong>` +
            `<pre>${escapeHtml(String(err))}</pre></div>`;
        }
      }
    })();
  });

  // Plugin-contributed fenced code block placeholders are filled post-mount.
  $effect(() => {
    void html;
    void theme;
    void pluginRegistry.editorSchemaVersion;
    const el = host;
    if (!el) return;
    const nodes = el.querySelectorAll<HTMLElement>(".plugin-fence-viewer");
    if (nodes.length === 0) return;
    let cancelled = false;
    const cleanups: Array<() => void> = [];

    for (const node of nodes) {
      const lang = node.getAttribute("data-plugin-lang") ?? "";
      const block = pluginRegistry.getFenceBlock(lang);
      if (!block) continue;
      const source = decodeMermaidSource(node.getAttribute("data-source") ?? "");
      node.innerHTML = "";
      void Promise.resolve()
        .then(() => block.render(source, node, { theme }))
        .then((fn) => {
          if (typeof fn === "function") {
            if (cancelled) fn();
            else cleanups.push(fn);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          node.innerHTML = `<div class="plugin-fence-error"><strong>Plugin (${escapeHtml(lang)}) error</strong><pre>${escapeHtml(String(err))}</pre></div>`;
        });
    }

    return () => {
      cancelled = true;
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
    };
  });

  // Click (or Enter/Space) on a rendered diagram opens the full-size preview
  // child window — the same entry point the editor's click uses. One pair of
  // delegated listeners on the persistent host: the .markdown innerHTML is
  // replaced on every content change, so per-placeholder listeners would
  // churn on every render.
  $effect(() => {
    const el = host;
    if (!el) return;

    function open(viewerEl: HTMLElement): void {
      void openMermaidWindow(decodeMermaidSource(viewerEl.dataset.source ?? ""));
    }

    const onClick = (e: MouseEvent) => {
      // Left button only, no modifiers (right-click keeps the context menu).
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      // Links inside a diagram (mermaid click-callbacks) keep navigating.
      if (target.closest("a")) return;
      const viewerEl = target.closest<HTMLElement>(".mermaid-viewer");
      if (!viewerEl || viewerEl.dataset.state !== "ok") return;
      // A click that ends a drag-selection is copy intent, not a diagram click.
      if (window.getSelection()?.toString()) return;
      open(viewerEl);
    };

    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest("a")) return; // a focused in-diagram link keeps its activation
      const viewerEl = target.closest<HTMLElement>(".mermaid-viewer");
      if (!viewerEl || viewerEl.dataset.state !== "ok") return;
      e.preventDefault(); // Space would otherwise scroll the page
      open(viewerEl);
    };

    const onContextMenu = (e: MouseEvent) => {
      // Right-click on a rendered diagram → the app-wide "Show in new
      // window" menu (the same window left-click opens). Only "ok" diagrams
      // open the menu — error/empty/pending diagrams keep the native menu
      // (and their own context), matching the left-click guard.
      const target = e.target;
      if (!(target instanceof Element)) return;
      const viewerEl = target.closest<HTMLElement>(".mermaid-viewer");
      if (!viewerEl || viewerEl.dataset.state !== "ok") return;
      openMermaidContextMenu(e, decodeMermaidSource(viewerEl.dataset.source ?? ""), viewerEl);
    };

    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKeydown);
    el.addEventListener("contextmenu", onContextMenu);
    return () => {
      el.removeEventListener("click", onClick);
      el.removeEventListener("keydown", onKeydown);
      el.removeEventListener("contextmenu", onContextMenu);
    };
  });
</script>

<!-- Content is sanitized with DOMPurify before rendering. -->
<!-- eslint-disable-next-line svelte/no-at-html-tags -->
<div class="markdown" bind:this={host}>{@html html}</div>
