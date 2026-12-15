<script lang="ts">
  import { trapFocus } from "$lib/utils/focus-trap";

  interface Props {
    title: string;
    message?: string;
    placeholder?: string;
    defaultValue?: string;
    multiline?: boolean;
    confirmLabel?: string;
    cancelLabel?: string;
    onSubmit: (value: string) => void;
    onCancel: () => void;
  }

  let {
    title,
    message,
    placeholder = "",
    defaultValue = "",
    multiline = false,
    confirmLabel = "OK",
    cancelLabel = "Cancel",
    onSubmit,
    onCancel,
  }: Props = $props();

  let value = $state("");
  let initialized = false;
  let fieldEl: HTMLInputElement | HTMLTextAreaElement | undefined = $state();

  $effect(() => {
    if (!initialized) {
      value = defaultValue;
      initialized = true;
    }
  });

  $effect(() => {
    fieldEl?.focus();
    fieldEl?.select();
  });

  function submit(e?: Event) {
    e?.preventDefault();
    onSubmit(value);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    } else if (multiline && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSubmit(value);
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="overlay" role="presentation" onclick={onCancel}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="dialog"
    role="dialog"
    aria-modal="true"
    aria-label={title}
    tabindex="-1"
    use:trapFocus
    onclick={(e) => e.stopPropagation()}
  >
    <h3>{title}</h3>
    {#if message}
      <p class="msg">{message}</p>
    {/if}
    <form onsubmit={submit}>
      {#if multiline}
        <textarea
          bind:this={fieldEl}
          bind:value
          rows="5"
          {placeholder}
          aria-label={title}
        ></textarea>
        <p class="hint">Press Ctrl+Enter (Cmd+Enter on macOS) to submit.</p>
      {:else}
        <input
          bind:this={fieldEl}
          bind:value
          type="text"
          {placeholder}
          aria-label={title}
        />
      {/if}
      <div class="actions">
        <button type="button" onclick={onCancel}>{cancelLabel}</button>
        <button type="submit" class="primary">{confirmLabel}</button>
      </div>
    </form>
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
    z-index: 60;
  }

  .dialog {
    background: var(--bg-panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 18px 20px;
    width: min(480px, 92vw);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25);
  }

  h3 {
    margin: 0 0 8px;
    font-size: 1rem;
  }

  .msg {
    margin: 0 0 12px;
    font-size: 0.88rem;
    opacity: 0.8;
    line-height: 1.4;
  }

  input,
  textarea {
    width: 100%;
    box-sizing: border-box;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    border-radius: 6px;
    padding: 8px 10px;
    font: inherit;
    font-size: 0.9rem;
    resize: vertical;
  }

  input:focus,
  textarea:focus {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .hint {
    margin: 6px 0 0;
    font-size: 0.75rem;
    opacity: 0.6;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 14px;
  }

  button {
    border: 1px solid var(--border);
    background: transparent;
    color: inherit;
    padding: 6px 14px;
    border-radius: 7px;
    cursor: pointer;
    font-size: 0.85rem;
  }

  button:hover {
    background: var(--bg-hover);
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
</style>
