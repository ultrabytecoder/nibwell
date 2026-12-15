<script lang="ts">
  import type { SaveState } from "$lib/stores/session.svelte";

  interface Props {
    content: string;
    saveState: SaveState;
    dirty: boolean;
    conflict: boolean;
    metaSize: number | null;
  }

  let { content, saveState, dirty, conflict, metaSize }: Props = $props();

  const words = $derived(content.trim() ? content.trim().split(/\s+/).length : 0);
  const lines = $derived(content ? content.split("\n").length : 0);

  const statusText = $derived.by(() => {
    if (conflict) return "Conflict!";
    if (saveState === "saving") return "Saving…";
    if (saveState === "error") return "Save failed";
    if (dirty) return "Unsaved changes";
    if (saveState === "saved") return "Saved";
    return "Ready";
  });

  const statusClass = $derived.by(() => {
    if (conflict) return "warn";
    if (saveState === "error") return "err";
    if (dirty || saveState === "saving") return "busy";
    return "";
  });
</script>

<div class="statusbar">
  <span
    class="status"
    class:busy={statusClass === "busy"}
    class:warn={statusClass === "warn"}
    class:err={statusClass === "err"}
  >
    {statusText}
  </span>
  <span class="spacer"></span>
  <span class="muted">{words} words</span>
  <span class="muted">{lines} lines</span>
  {#if metaSize !== null}
    <span class="muted">{(metaSize / 1024).toFixed(1)} KB</span>
  {/if}
</div>

<style>
  .statusbar {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 3px 12px;
    font-size: 0.75rem;
    border-top: 1px solid rgba(127, 127, 127, 0.25);
    background: rgba(127, 127, 127, 0.05);
  }

  .spacer {
    flex: 1;
  }

  .muted {
    opacity: 0.55;
  }

  .busy {
    color: #2563eb;
  }

  .warn {
    color: #eab308;
    font-weight: 600;
  }

  .err {
    color: #dc2626;
    font-weight: 600;
  }
</style>
