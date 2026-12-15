<script lang="ts">
  import { trapFocus } from "$lib/utils/focus-trap";

  interface Props {
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel: string;
    secondaryLabel?: string;
    onConfirm: () => void;
    onSecondary?: () => void;
    onCancel: () => void;
  }

  let {
    title,
    message,
    confirmLabel,
    cancelLabel,
    secondaryLabel,
    onConfirm,
    onSecondary,
    onCancel,
  }: Props = $props();

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onCancel();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- Click-to-cancel is covered for keyboard users by the Esc handler on svelte:window. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="overlay" role="presentation" onclick={onCancel}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="dialog"
    role="alertdialog"
    aria-modal="true"
    tabindex="-1"
    aria-label={title}
    use:trapFocus
    onclick={(e) => e.stopPropagation()}
  >
    <h2>{title}</h2>
    <p>{message}</p>
    <div class="actions">
      <button class="danger" onclick={onCancel}>{cancelLabel}</button>
      {#if secondaryLabel && onSecondary}
        <button onclick={onSecondary}>{secondaryLabel}</button>
      {/if}
      <button class="primary" onclick={onConfirm}>{confirmLabel}</button>
    </div>
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 50;
  }

  .dialog {
    background: var(--dialog-bg, #fff);
    color: inherit;
    border-radius: 12px;
    padding: 1.25rem 1.5rem;
    max-width: 420px;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3);
  }

  h2 {
    margin: 0 0 0.6rem;
    font-size: 1.05rem;
  }

  p {
    margin: 0 0 1rem;
    font-size: 0.88rem;
    line-height: 1.5;
  }

  .actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }

  button {
    border: 1px solid rgba(127, 127, 127, 0.4);
    background: transparent;
    color: inherit;
    padding: 6px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 0.85rem;
  }

  button.primary {
    background: #2563eb;
    border-color: #2563eb;
    color: #fff;
  }

  button.danger {
    color: #dc2626;
    border-color: rgba(220, 38, 38, 0.4);
  }

  button:hover {
    filter: brightness(1.08);
  }

  @media (prefers-color-scheme: dark) {
    .dialog {
      --dialog-bg: #262626;
    }
  }
</style>
