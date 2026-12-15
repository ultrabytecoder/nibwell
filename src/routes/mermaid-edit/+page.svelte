<script lang="ts">
  /**
   * Full-window mermaid edit view.
   *
   * Runs in the transient external "mermaid-edit" child window. The
   * committed source travels via the Rust state (src-tauri/src/mermaid.rs)
   * — pulled on mount, race-free — and the unsaved draft lives only in
   * the child (never in the URL, never written per keystroke). Saving is
   * an IPC round-trip to the main window: the child emits
   * `mermaid-edit-saved`, the main window re-validates and applies the
   * edit, and only then acks — this window destroys itself on that ack,
   * never on a timeout. Cancellation (Esc / Cancel / OS close) emits
   * `mermaid-edit-exited` and destroys itself after a native confirm when
   * the draft is dirty. The child owns closing itself in both cases; the
   * main window never destroys it.
   */
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { emitTo, listen } from "@tauri-apps/api/event";
  import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
  import { ask } from "@tauri-apps/plugin-dialog";
  import MermaidEditView from "$lib/components/Common/MermaidEditView.svelte";
  import {
    MERMAID_EDIT_ACK_EVENT,
    MERMAID_EDIT_DIRTY_EVENT,
    MERMAID_EDIT_EXITED_EVENT,
    MERMAID_EDIT_NOTICE_EVENT,
    MERMAID_EDIT_RELOAD_EVENT,
    MERMAID_EDIT_SAVED_EVENT,
    type MermaidEditPayload,
  } from "$lib/utils/mermaid-edit-window";

  let initialSource = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let saving = $state(false);
  let hasMountedEver = $state(false);
  let reloadKey = $state(0);

  /** True while the draft is unsaved (echoed by the view's onDirtyChange). */
  let dirtyKnown = $state(false);

  // Ack plumbing (one pending save at a time).
  let ackWaiter: ((ack: { ok: boolean; reason?: string }) => void) | null = null;
  let ackTimer: ReturnType<typeof setTimeout> | null = null;
  // Re-entrant guard: an OS close must never double-fire a confirm/destroy.
  let closing = false;

  function conflictMessage(reason?: string): string {
    switch (reason) {
      case "document-changed":
        return "The document changed while the edit window was open — save was not applied. Re-open the diagram and retry.";
      case "stale-target":
        return "This diagram was modified or deleted since it was opened — save was not applied. The draft is preserved here.";
      case "ambiguous-target":
        return "Multiple identical diagrams were found in the document — save was not applied. The draft is preserved here.";
      case "write-failed":
        return "The edit could not be written to the editor — save was not applied. The draft is preserved here.";
      case "no-context":
        return "The editor no longer tracks this diagram — the save was not applied. The draft is preserved here.";
      default:
        return "Save could not be confirmed — the window stays open. Retry or cancel.";
    }
  }

  function waitForAck(ms = 5000): Promise<{ ok: boolean; reason?: string } | null> {
    return new Promise((resolve) => {
      if (ackTimer) clearTimeout(ackTimer);
      ackWaiter = (ack) => {
        if (ackTimer) clearTimeout(ackTimer);
        ackWaiter = null;
        resolve(ack);
      };
      ackTimer = setTimeout(() => {
        if (ackWaiter) {
          ackWaiter = null;
          resolve(null);
        }
      }, ms);
    });
  }

  async function handleSave(source: string) {
    if (saving || initialSource === null) return;
    saving = true;
    notice = null;
    const sourceAtSave = source;
    const ackPromise = waitForAck();
    try {
      await emitTo("main", MERMAID_EDIT_SAVED_EVENT, { source: sourceAtSave });
    } catch (e) {
      console.error("Failed to send mermaid edit save:", e);
      saving = false;
      notice =
        "Could not reach the editor window — save was not sent. The draft is preserved here.";
      return;
    }
    const ack = await ackPromise;
    saving = false;
    if (ack?.ok) {
      closing = true;
      try {
        await getCurrentWebviewWindow().destroy();
      } catch {
        // Non-Tauri environment: stay open.
      }
      return;
    }
    notice = conflictMessage(ack?.reason);
  }

  async function handleCancel() {
    if (closing || saving) return;
    if (dirtyKnown) {
      const confirmed = await ask("Discard unsaved changes?", {
        title: "Edit Mermaid diagram",
        kind: "warning",
        okLabel: "Discard",
        cancelLabel: "Keep editing",
      });
      if (!confirmed) return;
    }
    closing = true;
    try {
      await emitTo("main", MERMAID_EDIT_EXITED_EVENT, { saved: false });
    } catch {
      // Main unreachable — nothing to clean up anyway.
    }
    try {
      await getCurrentWebviewWindow().destroy();
    } catch {
      // Non-Tauri environment: nothing to do.
    }
  }

  function onDirtyChange(d: boolean) {
    dirtyKnown = d;
    void emitTo("main", MERMAID_EDIT_DIRTY_EVENT, { dirty: d }).catch(() => {});
  }

  onMount(() => {
    let disposed = false;
    const unlistenFns: Array<() => void> = [];
    let closeUnlisten: (() => void) | null = null;

    void invoke<MermaidEditPayload | null>("get_mermaid_edit")
      .then((payload) => {
        if (disposed) return;
        initialSource = payload?.source ?? "";
        hasMountedEver = true;
      })
      .catch((e) => {
        console.error("get_mermaid_edit failed:", e);
      });

    void (async () => {
      unlistenFns.push(
        await listen<MermaidEditPayload>(MERMAID_EDIT_RELOAD_EVENT, async (e) => {
          const next = e.payload?.source;
          if (typeof next !== "string") return;
          notice = null;
          dirtyKnown = false;
          initialSource = next;
          reloadKey++;
        }),
      );
      unlistenFns.push(
        await listen<{ ok: boolean; reason?: string }>(MERMAID_EDIT_ACK_EVENT, (e) => {
          ackWaiter?.(e.payload);
        }),
      );
      unlistenFns.push(
        await listen<{ message: string }>(MERMAID_EDIT_NOTICE_EVENT, (e) => {
          notice = e.payload?.message ?? null;
        }),
      );
    })();

    // OS close (X / Cmd+W / Alt+F4): never let the window die un-cleaned.
    void getCurrentWebviewWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        await handleCancel();
      })
      .then((fn) => {
        closeUnlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (ackTimer) clearTimeout(ackTimer);
      closeUnlisten?.();
      for (const fn of unlistenFns) fn();
    };
  });
</script>

<div class="canvas">
  {#if !hasMountedEver || initialSource === null}
    <div class="loading">Loading diagram…</div>
  {:else}
    {#key reloadKey}
      <MermaidEditView
        {initialSource}
        {notice}
        {saving}
        {onDirtyChange}
        onSave={handleSave}
        onCancel={handleCancel}
      />
    {/key}
  {/if}
</div>

<style>
  .canvas {
    height: 100vh;
    background: var(--bg, #ffffff);
    color: var(--fg, #1a1a1a);
  }

  .loading {
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    color: rgba(127, 127, 127, 0.7);
    font-style: italic;
    font-size: 1.1rem;
  }
</style>
