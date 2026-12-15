<script lang="ts">
  interface Props {
    path: string;
    onKeepMine: () => void;
    onUseDisk: () => void;
  }

  let { path, onKeepMine, onUseDisk }: Props = $props();

  const name = $derived(path.replace(/.*[\\/]/, ""));

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onUseDisk();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="overlay" role="presentation">
  <div class="dialog" role="alertdialog" aria-modal="true" aria-label="File conflict">
    <h2>⚠ “{name}” was changed on disk</h2>
    <p>
      You have unsaved changes, and the file on disk was modified by another process. Choose how to
      proceed.
    </p>
    <div class="actions">
      <button class="primary" onclick={onUseDisk}>Use disk version</button>
      <button onclick={onKeepMine}>Keep my changes</button>
    </div>
    <p class="hint">Esc = use disk version</p>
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

  button:hover {
    filter: brightness(1.08);
  }

  .hint {
    margin-top: 0.8rem;
    font-size: 0.72rem;
    opacity: 0.5;
  }

  @media (prefers-color-scheme: dark) {
    .dialog {
      --dialog-bg: #262626;
    }
  }
</style>
