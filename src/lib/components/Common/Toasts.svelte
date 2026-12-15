<script lang="ts">
  import { toasts } from "$lib/stores/toast.svelte";
</script>

{#if toasts.items.length}
  <div class="toasts" role="status" aria-live="polite">
    {#each toasts.items as t (t.id)}
      <button
        class="toast"
        class:info={t.kind === "info"}
        class:success={t.kind === "success"}
        class:error={t.kind === "error"}
        title="Dismiss"
        onclick={() => toasts.dismiss(t.id)}
      >
        <span class="msg">{t.message}</span>
        <span class="x" aria-hidden="true">×</span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .toasts {
    position: fixed;
    right: 16px;
    bottom: 40px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 100;
    max-width: 380px;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-raised);
    color: var(--text);
    padding: 9px 12px;
    font-size: 0.84rem;
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.2);
    cursor: pointer;
    text-align: left;
  }

  .toast.info {
    border-left: 3px solid var(--accent);
  }

  .toast.success {
    border-left: 3px solid #16a34a;
  }

  .toast.error {
    border-left: 3px solid var(--error);
  }

  .msg {
    overflow-wrap: anywhere;
  }

  .x {
    opacity: 0.5;
    font-size: 1rem;
    line-height: 1;
  }

  .toast:hover .x {
    opacity: 1;
  }
</style>
