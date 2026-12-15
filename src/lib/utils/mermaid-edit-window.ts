/**
 * Full-window mermaid edit window.
 *
 * The edit view (source + live-rendered preview) lives in a separate
 * child `WebviewWindow` ("mermaid-edit") rendering the `/mermaid-edit`
 * SvelteKit route. The initial source lives in Rust
 * (src-tauri/src/mermaid.rs) so it never travels through a URL; the
 * child pulls it on mount (race-free, same pattern as the read-only
 * preview window).
 *
 * The edit context (view / oldSource / docPath / dirty) lives in module
 * state here. On save the child emits `mermaid-edit-saved`; the main
 * window re-validates the target node dynamically (active-doc path +
 * single-match scan), applies the edit, syncs the preview window, then
 * acks. The child owns closing itself (via destroy) once the save is
 * applied or cancelled — the main window never destroys it.
 *
 * A second double-click with a clean existing session refreshes the
 * payload (reload event); with a dirty session it refuses — focuses the
 * existing window and shows an in-window banner — and never silently
 * overwrites unsaved work.
 */

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { EditorView } from "@tiptap/pm/view";
import type { Node as PmNode } from "@tiptap/pm/model";
import { toasts } from "$lib/stores/toast.svelte";
import { normalizeMermaidSource } from "$lib/utils/mermaid";
import { syncMermaidWindowIfOpen } from "$lib/utils/mermaid-window";

/** Label of the full-window edit window. */
export const MERMAID_EDIT_WINDOW_LABEL = "mermaid-edit";

/** child → main: user pressed Save. Payload: the draft source. */
export const MERMAID_EDIT_SAVED_EVENT = "mermaid-edit-saved";
/** main → child: save applied or rejected. */
export const MERMAID_EDIT_ACK_EVENT = "mermaid-edit-save-ack";
/** child → main: user cancelled and is destroying the window. */
export const MERMAID_EDIT_EXITED_EVENT = "mermaid-edit-exited";
/** child → main: dirty-state flip. */
export const MERMAID_EDIT_DIRTY_EVENT = "mermaid-edit-dirty";
/** main → child: reload the draft (second double-click, clean session). */
export const MERMAID_EDIT_RELOAD_EVENT = "mermaid-edit-reload";
/** main → child: refuse-and-focus banner. */
export const MERMAID_EDIT_NOTICE_EVENT = "mermaid-edit-notice";

export interface MermaidEditPayload {
  source: string;
}

export interface MermaidEditContext {
  /** The editor view that owns the node being edited. */
  view: EditorView;
  /** The committed node value when the session was opened. */
  oldSource: string;
  /** The active document path when the session was opened (re-checked at save). */
  docPath: string | null;
  /** The position of the edited node when the session was opened. */
  nodePos: number | null;
  /** Unsaved-change flag as tracked from the child. */
  dirty: boolean;
}

let current: MermaidEditContext | null = null;
let listenersRegistered = false;
let activeDocPathProvider: (() => string | null) | null = null;

/** Register the accessor used to re-check the active document at save time. */
export function setActiveDocPathProvider(fn: (() => string | null) | null): void {
  activeDocPathProvider = fn;
}

export function getActiveDocPath(): string | null {
  return activeDocPathProvider ? activeDocPathProvider() : null;
}

/** Every document node matching `source` (zero or more). */
function findMatchingNodes(view: EditorView, source: string): Array<{ pos: number; node: PmNode }> {
  const target = normalizeMermaidSource(source);
  const matches: Array<{ pos: number; node: PmNode }> = [];
  view.state.doc.descendants((node, pos) => {
    if (
      node.type.name === "mermaidDiagram" &&
      normalizeMermaidSource(node.attrs.source ?? "") === target
    ) {
      matches.push({ pos, node });
    }
    return true;
  });
  return matches;
}

async function emitAck(ok: boolean, reason?: string): Promise<void> {
  try {
    await emitTo(MERMAID_EDIT_WINDOW_LABEL, MERMAID_EDIT_ACK_EVENT, { ok, reason });
  } catch (e) {
    console.error("Failed to ack mermaid edit save:", e);
  }
}

async function handleSaved(payload: MermaidEditPayload): Promise<void> {
  const ctx = current;
  if (!ctx) {
    await emitAck(false, "no-context");
    return;
  }
  if (getActiveDocPath() !== ctx.docPath) {
    await emitAck(false, "document-changed");
    return;
  }
  const matches = findMatchingNodes(ctx.view, ctx.oldSource);
  // Ambiguous: identical diagrams may coexist in one document. If the node
  // that was opened still exists at its position when the session opened,
  // edit that — never a sibling with identical content.
  let target: { pos: number; node: PmNode } | null = null;
  if (matches.length === 1) {
    target = matches[0];
  } else if (matches.length > 1 && ctx.nodePos !== null) {
    const original = matches.find((m) => m.pos === ctx.nodePos);
    if (original) target = original;
  }
  if (!target) {
    // Ambiguous or missing — never guess.
    await emitAck(false, matches.length === 0 ? "stale-target" : "ambiguous-target");
    return;
  }
  const normalized = normalizeMermaidSource(payload.source);
  try {
    ctx.view.dispatch(
      ctx.view.state.tr.setNodeMarkup(target.pos, null, {
        ...target.node.attrs,
        source: normalized,
      }),
    );
  } catch (e) {
    console.error("Failed to write mermaid edit:", e);
    await emitAck(false, "write-failed");
    return;
  }
  // Update the bookkeeping BEFORE the child destroys itself, so a delayed
  // CloseRequested never falsely prompts "discard changes" after a save.
  if (current) current.oldSource = normalized;
  await syncMermaidWindowIfOpen(normalized);
  await emitAck(true);
}

async function ensureListeners(): Promise<void> {
  if (listenersRegistered) return;
  listenersRegistered = true;
  await listen<MermaidEditPayload>(MERMAID_EDIT_SAVED_EVENT, (e) => void handleSaved(e.payload));
  await listen<{ dirty: boolean }>(MERMAID_EDIT_DIRTY_EVENT, (e) => {
    if (current) current.dirty = e.payload.dirty;
  });
  await listen(MERMAID_EDIT_EXITED_EVENT, () => {
    current = null;
  });
}

async function focusChild(): Promise<boolean> {
  try {
    const existing = await WebviewWindow.getByLabel(MERMAID_EDIT_WINDOW_LABEL);
    if (!existing) return false;
    await existing.unminimize().catch(() => {});
    await existing.show().catch(() => {});
    await existing.setFocus().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Open (or already-open) the edit window for `source`.
 *
 * - No window yet: write Rust state, create the window, register the context.
 * - Window exists + dirty session: refuse — focus it and show a banner.
 * - Window exists + clean session (or no tracked context): refresh payload
 *   + reload the draft + focus.
 */
export async function openMermaidEditWindow(
  source: string,
  ctx: Omit<MermaidEditContext, "dirty">,
): Promise<void> {
  if (!source.trim()) return;
  await ensureListeners();
  try {
    const existing = await WebviewWindow.getByLabel(MERMAID_EDIT_WINDOW_LABEL);
    if (existing) {
      if (current && current.dirty) {
        // Never silently overwrite unsaved work — focus the existing window
        // and tell it to finish editing first.
        const focused = await focusChild();
        if (focused) {
          await emitTo(MERMAID_EDIT_WINDOW_LABEL, MERMAID_EDIT_NOTICE_EVENT, {
            message:
              "Finish editing the current diagram first — cancel or save it before editing another.",
          }).catch(() => {});
          return;
        }
        // The window is unusable — the tracked session is stale. Clear it
        // and fall through to a fresh session rather than soft-locking.
        current = null;
        toasts.info("Previous edit window was unusable — opened a fresh one.");
      }
      // Clean session: refresh the payload and reload the draft.
      await invoke("set_mermaid_edit", { source });
      await emitTo(MERMAID_EDIT_WINDOW_LABEL, MERMAID_EDIT_RELOAD_EVENT, { source }).catch(
        () => {},
      );
      await focusChild();
      current = { ...ctx, dirty: false };
      return;
    }

    await invoke("set_mermaid_edit", { source });
    current = { ...ctx, dirty: false };

    const w = new WebviewWindow(MERMAID_EDIT_WINDOW_LABEL, {
      url: "/mermaid-edit",
      title: "Edit Mermaid diagram",
      width: 1000,
      height: 700,
      center: true,
      focus: true,
    });
    w.once("tauri://error", (e) => {
      console.error("Failed to open mermaid edit window:", e);
      toasts.error("Could not open the diagram edit window");
    });
  } catch (e) {
    console.error("openMermaidEditWindow failed:", e);
    toasts.error("Could not open the diagram edit window");
    current = null;
  }
}
