<script lang="ts">
  import { trapFocus } from "$lib/utils/focus-trap";
  import { isValidFileName } from "$lib/utils/paths";

  interface Props {
    /** The folder the new folder will be created in (display name). */
    dirLabel: string;
    /** Called with the trimmed name (no extension normalization — folders
     *  have none). */
    onCreate: (name: string) => void;
    onCancel: () => void;
  }

  let { dirLabel, onCreate, onCancel }: Props = $props();

  let name = $state("");
  const trimmed = $derived(name.trim());
  const valid = $derived(isValidFileName(trimmed));

  function submit() {
    if (!valid) return;
    onCreate(trimmed);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onCancel();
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
    tabindex="-1"
    aria-label="New folder"
    use:trapFocus={{ initial: "input" }}
    onclick={(e) => e.stopPropagation()}
  >
    <h2>New folder</h2>
    <p class="hint">In <span class="dir">{dirLabel}</span></p>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        type="text"
        class="name"
        placeholder="new folder"
        aria-label="Folder name"
        spellcheck="false"
        autocomplete="off"
        bind:value={name}
      />
      <div class="actions">
        <button type="button" onclick={onCancel}>Cancel</button>
        <button type="submit" class="primary" disabled={!valid}>Create</button>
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
    z-index: 50;
  }

  .dialog {
    background: var(--bg-raised);
    color: var(--text);
    border-radius: 12px;
    padding: 1.25rem 1.5rem;
    width: 380px;
    max-width: calc(100vw - 2rem);
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3);
  }

  h2 {
    margin: 0 0 0.35rem;
    font-size: 1.05rem;
  }

  .hint {
    margin: 0 0 0.9rem;
    font-size: 0.85rem;
    opacity: 0.7;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dir {
    font-weight: 600;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .name {
    font-size: 0.95rem;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: transparent;
    color: inherit;
    outline: none;
  }

  .name:focus {
    border-color: var(--accent);
  }

  .actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 6px;
  }

  button {
    border: 1px solid var(--border);
    background: transparent;
    color: inherit;
    padding: 6px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 0.85rem;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  button:not(:disabled):hover {
    filter: brightness(1.08);
  }
</style>
