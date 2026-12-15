<script lang="ts">
  import { trapFocus } from "$lib/utils/focus-trap";
  import { isValidFileName } from "$lib/utils/paths";

  interface Props {
    /** The node's current name (the input is pre-filled with it). */
    oldName: string;
    /** The containing folder's display name (shown as the "In …" hint). */
    dirLabel: string;
    /** Validation/backend error to show; null when none. The dialog stays
     *  open while an error is set so the user can fix the name. */
    error: string | null;
    /** Called with the trimmed new name (the page performs the rename). */
    onRename: (name: string) => void;
    /** Called whenever the user edits the name (the page uses it to clear a
     *  stale error, since a changed name no longer applies to it). */
    onEdit?: () => void;
    onCancel: () => void;
  }

  let { oldName, dirLabel, error, onRename, onEdit, onCancel }: Props = $props();

  // The dialog remounts fresh each time it opens ({#if renameTarget}), so
  // seeding from the prop's value at mount is exactly the prefill wanted.
  // svelte-ignore state_referenced_locally
  let name = $state(oldName);
  let inputEl = $state<HTMLInputElement | null>(null);
  const trimmed = $derived(name.trim());
  const valid = $derived(isValidFileName(trimmed));
  /** Submitting an unchanged name would be a no-op — keep it out of reach. */
  const unchanged = $derived(trimmed === oldName);

  // Select the base name (extension left untouched), the conventional
  // rename affordance. Same dot rule as `hasExtension`: a dot at index > 0.
  $effect(() => {
    const el = inputEl;
    if (!el) return;
    const dot = oldName.indexOf(".", 1);
    el.setSelectionRange(0, dot > 0 ? dot : oldName.length);
  });

  function submit() {
    if (!valid || unchanged) return;
    onRename(trimmed);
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
    aria-label="Rename"
    use:trapFocus={{ initial: "input" }}
    onclick={(e) => e.stopPropagation()}
  >
    <h2>Rename</h2>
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
        aria-label="New name"
        spellcheck="false"
        autocomplete="off"
        oninput={() => onEdit?.()}
        bind:this={inputEl}
        bind:value={name}
      />
      {#if error}
        <div class="error" role="alert">{error}</div>
      {:else if unchanged}
        <div class="preview" aria-hidden="true">Name unchanged</div>
      {/if}
      <div class="actions">
        <button type="button" onclick={onCancel}>Cancel</button>
        <button type="submit" class="primary" disabled={!valid || unchanged}>Rename</button>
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

  .error {
    font-size: 0.8rem;
    color: var(--error);
    padding-left: 2px;
  }

  .preview {
    font-size: 0.8rem;
    opacity: 0.6;
    padding-left: 2px;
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
