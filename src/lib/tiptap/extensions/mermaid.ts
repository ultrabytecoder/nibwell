/**
 * Mermaid diagram node: a fenced ```mermaid code block rendered as a
 * diagram.
 *
 * Follows the math extension pattern: atom node storing the raw source,
 * markdown-it fence *renderer* override → placeholder HTML → parseHTML,
 * node view with async render (placeholder → fill, render-token race
 * guard), double-click to edit. Editing opens the full-window edit window
 * (source + live preview in a separate child window) via
 * `openMermaidEditWindow` — the ProseMirror plugin has no Svelte context,
 * so the window, its edit context, and its save/cancel events are owned
 * by that module.
 */

import { Node, Extension } from "@tiptap/core";
import type { CommandProps } from "@tiptap/core";
import type { MarkdownIt, Options, Token } from "markdown-it";
import type { MarkdownSerializerState } from "prosemirror-markdown";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Node as PmNode } from "@tiptap/pm/model";

import { escapeAttr, escapeHtml } from "../utils/escape";
import {
  getEffectiveTheme,
  normalizeMermaidSource,
  renderMermaid,
  subscribeToTheme,
} from "$lib/utils/mermaid";
import { getActiveDocPath, openMermaidEditWindow } from "$lib/utils/mermaid-edit-window";
import { openMermaidWindow } from "$lib/utils/mermaid-window";
import { openMermaidContextMenu } from "$lib/stores/mermaid-context-menu.svelte";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    mermaidDiagram: {
      /** Insert a mermaid diagram node with the given source. */
      insertMermaidDiagram: (source?: string) => ReturnType;
    };
  }
}

// ---------------------------------------------------------------------------
// markdown-it fence renderer override
// ---------------------------------------------------------------------------

const registeredMds = new WeakSet<object>();

/**
 * Override the fence renderer: when the fence language is "mermaid" emit a
 * placeholder div, otherwise delegate to the original renderer. Overriding
 * the *renderer* (not a block rule) reuses markdown-it's fence parsing
 * (marker/length/indent/closing-fence detection) and keeps the non-mermaid
 * path byte-identical to the stock output.
 *
 * Order note: tiptap-markdown wraps the stock fence renderer in the parser
 * constructor, before any `parse.setup` runs — so `originalFence` below is
 * already the wrapped (new-line-stripped) rule, exactly what the stock
 * pipeline used before this extension existed.
 */
export function setupMermaidRules(md: MarkdownIt): void {
  if (registeredMds.has(md)) return;
  registeredMds.add(md);

  const originalFence = md.renderer.rules.fence;

  // markdown-it calls rules as plain functions: `rules[type](tokens, i,
  // options, env, this)` — the renderer arrives as the 5th arg, so we
  // delegate by direct call (no `.call`, which would misbind `this`).
  md.renderer.rules.fence = function (
    tokens: Token[],
    i: number,
    options: Options,
    env: unknown,
    self: MarkdownIt["renderer"],
  ): string {
    const token = tokens[i];
    const lang = (token.info || "").trim().split(/\s+/)[0];
    if (lang === "mermaid") {
      // token.content is the RAW (unescaped) fence body — attribute-escape it.
      return `<div data-type="mermaid-diagram" data-source="${escapeAttr(token.content)}"></div>\n`;
    }
    return originalFence!(tokens, i, options, env, self);
  };
}

// ---------------------------------------------------------------------------
// Async node view
// ---------------------------------------------------------------------------

/**
 * Node view that renders the node's source through mermaid into its own DOM
 * element. `mermaid.render` is async, so the view shows a loading placeholder
 * first and fills in when the render completes. A render token cancels stale
 * renders (source changed before a render finished).
 *
 * `ignoreMutation`: we own `dom.innerHTML` (it changes *after* dispatches,
 * once the async render lands) — ProseMirror must not resync on it.
 * No `stopEvent`: clicks inside the SVG must still reach ProseMirror so the
 * atom node gets a NodeSelection (and Delete/Backspace can remove it).
 */
function mermaidNodeView() {
  return (ctx: { node: PmNode }) => {
    const dom = document.createElement("div");
    dom.className = "mermaid-diagram";

    let renderToken = 0;
    let currentSource = (ctx.node.attrs.source ?? "") as string;

    async function doRender() {
      const token = ++renderToken;
      dom.innerHTML = '<div class="mermaid-loading">Rendering diagram…</div>';
      try {
        const svg = await renderMermaid(currentSource, getEffectiveTheme());
        if (token !== renderToken) return;
        if (svg === "") {
          dom.innerHTML = '<div class="mermaid-empty">Empty diagram</div>';
        } else {
          dom.innerHTML = svg;
        }
      } catch (err) {
        if (token !== renderToken) return;
        // Also the jsdom degradation path (real rendering is impossible
        // in the test environment).
        dom.innerHTML =
          `<div class="mermaid-error"><strong>Mermaid syntax error</strong>` +
          `<pre>${escapeHtml(String(err))}</pre></div>`;
      }
    }

    doRender();
    const unsubscribeTheme = subscribeToTheme(() => doRender());

    // Right-click → the app-wide "Show in new window" context menu (the
    // shared store feeds the one <ContextMenu> the page renders; the native
    // menu is kept for non-diagrams). The listener is bound on the wrapper
    // dom at creation so it survives update() — ProseMirror reuses the node
    // view instance and swaps innerHTML in place.
    const onContextMenu = (event: MouseEvent) => {
      openMermaidContextMenu(event, currentSource, dom);
    };
    dom.addEventListener("contextmenu", onContextMenu);

    return {
      dom,
      update(node: PmNode) {
        if (node.type.name !== "mermaidDiagram") return false;
        currentSource = (node.attrs.source ?? "") as string;
        doRender();
        return true;
      },
      destroy() {
        unsubscribeTheme();
        dom.removeEventListener("contextmenu", onContextMenu);
      },
      selectNode() {
        dom.classList.add("node-selected");
      },
      deselectNode() {
        dom.classList.remove("node-selected");
      },
      ignoreMutation() {
        return true;
      },
    };
  };
}

// ---------------------------------------------------------------------------
// Double-click editing (opens the Svelte dialog via the module store)
// ---------------------------------------------------------------------------

const mermaidPluginKey = new PluginKey("nibwellMermaid");

/**
 * Delay before a single-click opens the full-screen preview, so the two
 * clicks of a double-click never open the window (the double-click handler
 * cancels the pending timer and opens the edit dialog instead).
 */
const CLICK_PREVIEW_DELAY_MS = 220;

export function mermaidPlugin(): Plugin {
  let pendingPreviewTimer: ReturnType<typeof setTimeout> | null = null;

  function clearPendingPreviewTimer(): void {
    if (pendingPreviewTimer !== null) clearTimeout(pendingPreviewTimer);
    pendingPreviewTimer = null;
  }

  return new Plugin({
    key: mermaidPluginKey,
    props: {
      handleClickOn(_view, _pos, node, _nodePos, event) {
        // Left button only, no modifiers, and only for mermaid diagrams
        // (handled by ProseMirror itself everywhere else).
        if (
          node.type.name !== "mermaidDiagram" ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return false;
        }
        const source = (node.attrs.source ?? "") as string;
        // Empty block: nothing to preview (falls back to the normal node selection).
        if (!source.trim()) return false;
        clearPendingPreviewTimer();
        pendingPreviewTimer = setTimeout(() => {
          pendingPreviewTimer = null;
          void openMermaidWindow(source);
        }, CLICK_PREVIEW_DELAY_MS);
        return false; // let ProseMirror handle the click (node selection)
      },
      handleDoubleClickOn(view, _pos, node, nodePos, _event) {
        // A double-click fires two clicks first — none of them may open the
        // preview, so the pending timer is cancelled here (also for non-mermaid
        // double-clicks, to retire a stale timer from a preceding click).
        clearPendingPreviewTimer();
        if (node.type.name !== "mermaidDiagram") return false;
        const source = (node.attrs.source ?? "") as string;
        if (!source.trim()) return false;
        void openMermaidEditWindow(source, {
          view,
          oldSource: source,
          docPath: getActiveDocPath(),
          nodePos,
        });
        return true;
      },
    },
    destroy() {
      clearPendingPreviewTimer();
    },
  });
}

// ---------------------------------------------------------------------------
// Node extension
// ---------------------------------------------------------------------------

function mermaidSerialize(state: MarkdownSerializerState, node: PmNode): void {
  // Parsed fence content is `""` or ends with exactly one `\n` (markdown-it
  // fence rule, keepLastLF=true), so writing it verbatim between the fence
  // lines is a byte-exact identity — no extra newline (which would insert a
  // blank line before the closing fence on every save).
  const source = normalizeMermaidSource((node.attrs.source ?? "") as string);
  state.write("```mermaid\n");
  state.write(source);
  state.write("```");
  state.closeBlock(node);
}

export const MermaidDiagram = Node.create({
  name: "mermaidDiagram",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      source: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="mermaid-diagram"]',
        getAttrs: (dom) => ({
          source: normalizeMermaidSource((dom as HTMLElement).getAttribute("data-source") ?? ""),
        }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    // Source text as fallback content (clipboard, print); the node view
    // renders the SVG in the editor instead.
    return [
      "div",
      { "data-type": "mermaid-diagram", "data-source": node.attrs.source, ...HTMLAttributes },
      node.attrs.source ?? "",
    ];
  },

  addNodeView() {
    return mermaidNodeView();
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PmNode) {
          mermaidSerialize(state, node);
        },
        parse: {
          setup(md: MarkdownIt) {
            setupMermaidRules(md);
          },
        },
      },
    };
  },

  addCommands() {
    return {
      insertMermaidDiagram:
        (source?: string) =>
        ({ commands }: CommandProps) => {
          const value = normalizeMermaidSource(source ?? "graph TD\n    A --> B\n");
          return commands.insertContent({
            type: this.name,
            attrs: { source: value },
          });
        },
    };
  },
});

export function mermaidExtensions() {
  return [
    MermaidDiagram,
    Extension.create({
      name: "nibwellMermaidRendering",
      addProseMirrorPlugins() {
        return [mermaidPlugin()];
      },
    }),
  ];
}
