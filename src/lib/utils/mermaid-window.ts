/**
 * Full-screen mermaid preview window.
 *
 * The preview is a single fixed-label child WebviewWindow ("mermaid-view")
 * rendering the `/mermaid-view` SvelteKit route at a maximized size. The
 * current diagram source lives in Rust (see src-tauri/src/mermaid.rs) so it
 * never has to travel through a URL: the main window writes the source there
 * and pushes a "mermaid-updated" event for live updates while the window is
 * already open.
 *
 * Every entry point writes the Rust state before touching the window, so a
 * remounting child window always pulls the diagram that was last clicked —
 * not a stale one.
 *
 * A failed open is surfaced via the toast queue (the webview console is
 * invisible to the user) but never thrown: a failed window open must not
 * break the editor (the double-click edit dialog must keep working).
 */

import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { toasts } from "$lib/stores/toast.svelte";

/** Label of the full-screen preview window (matched by capabilities & denylist). */
export const MERMAID_WINDOW_LABEL = "mermaid-view";

/** Event the main window emits to the child window on every diagram change. */
export const MERMAID_UPDATED_EVENT = "mermaid-updated";

export interface MermaidPreviewPayload {
  source: string;
}

/**
 * Open (or already-open) the full-screen preview window for `source`.
 * Empty diagrams are ignored — no point opening a window for a blank block.
 */
export async function openMermaidWindow(source: string): Promise<void> {
  if (!source.trim()) return;
  try {
    await invoke("set_mermaid_preview", { source });

    const existing = await WebviewWindow.getByLabel(MERMAID_WINDOW_LABEL);
    if (existing) {
      await emitTo(MERMAID_WINDOW_LABEL, MERMAID_UPDATED_EVENT, { source });
      // A freshly focused child window is already the active one; these
      // calls make a stale-state window behave like a freshly opened one.
      // Each can fail (window destroyed mid-call) — not worth surfacing.
      await existing.unminimize().catch(() => {});
      await existing.show().catch(() => {});
      await existing.setFocus().catch(() => {});
      return;
    }

    const w = new WebviewWindow(MERMAID_WINDOW_LABEL, {
      url: "/mermaid-view",
      title: "Mermaid Diagram",
      maximized: true,
      focus: true,
    });
    w.once("tauri://error", (e) => {
      console.error("Failed to open mermaid preview window:", e);
      toasts.error("Could not open the full-screen diagram window");
    });
  } catch (e) {
    console.error("openMermaidWindow failed:", e);
    toasts.error("Could not open the full-screen diagram window");
  }
}

/**
 * Keep an already-open preview window in sync (e.g. after the user edited a
 * diagram in the edit dialog). Never creates the window.
 */
export async function syncMermaidWindowIfOpen(source: string): Promise<void> {
  if (!source.trim()) return;
  try {
    await invoke("set_mermaid_preview", { source });
    const existing = await WebviewWindow.getByLabel(MERMAID_WINDOW_LABEL);
    if (!existing) return;
    await emitTo(MERMAID_WINDOW_LABEL, MERMAID_UPDATED_EVENT, { source });
  } catch (e) {
    console.error("syncMermaidWindowIfOpen failed:", e);
  }
}
