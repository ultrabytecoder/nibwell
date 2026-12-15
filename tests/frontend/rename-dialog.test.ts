import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";
import { fireEvent } from "@testing-library/svelte";
import RenameDialog from "$lib/components/Common/RenameDialog.svelte";

let target: HTMLElement;
let component: unknown;

beforeEach(() => {
  target = document.createElement("div");
  document.body.appendChild(target);
});

afterEach(() => {
  unmount(component as Parameters<typeof unmount>[0]);
  target.remove();
});

function mountDialog(
  overrides: Partial<{ oldName: string; dirLabel: string; error: string | null }> = {},
) {
  const onRename = vi.fn();
  const onEdit = vi.fn();
  const onCancel = vi.fn();
  component = mount(RenameDialog, {
    target,
    props: {
      oldName: "notes.md",
      dirLabel: "projects",
      error: null,
      onRename,
      onEdit,
      onCancel,
      ...overrides,
    },
  });
  return { onRename, onEdit, onCancel };
}

function input(): HTMLInputElement {
  return target.querySelector('input[aria-label="New name"]')!;
}

/** Set the input value and fire the `input` event (Svelte 5 bind:value). */
function type(value: string) {
  const el = input();
  el.value = value;
  fireEvent.input(el);
}

function renameButton(): HTMLButtonElement {
  return target.querySelector('button[type="submit"]')!;
}

describe("RenameDialog", () => {
  it("prefills the input with the current name", async () => {
    mountDialog({ oldName: "my file.txt" });
    await tick();
    expect(input().value).toBe("my file.txt");
  });

  it("selects the base name (extension not selected) on mount", async () => {
    mountDialog({ oldName: "my file.txt" });
    await tick();
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe("my file".length);
  });

  it("selects the whole name when there is no extension", async () => {
    mountDialog({ oldName: "README" });
    await tick();
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe("README".length);
  });

  it("does not re-select after the user edits the name", async () => {
    mountDialog({ oldName: "notes.md" });
    await tick();
    type("other");
    await tick();
    // Typing replaced the selection; the caret now sits after the new text
    // and the original prefill is gone.
    expect(input().value).toBe("other");
    expect(input().selectionEnd).toBe("other".length);
  });

  it("shows the target folder", async () => {
    mountDialog({ dirLabel: "my folder" });
    await tick();
    expect(target.querySelector(".hint")?.textContent).toContain("my folder");
  });

  it("calls onEdit when the user edits the name (stale-error clearing)", async () => {
    const { onEdit } = mountDialog();
    await tick();

    type("final.md");

    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("Rename is disabled while the name is unchanged", async () => {
    mountDialog();
    await tick();
    expect(renameButton().disabled).toBe(true);
    expect(target.querySelector(".preview")?.textContent).toBe("Name unchanged");
  });

  it("enables Rename for a changed, valid name and submits trimmed", async () => {
    const { onRename, onCancel } = mountDialog();
    await tick();

    type("  final.md  ");
    await tick();
    expect(renameButton().disabled).toBe(false);

    fireEvent.submit(target.querySelector("form")!);

    expect(onRename).toHaveBeenCalledWith("final.md");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("disables Rename for names containing a separator", async () => {
    mountDialog();
    await tick();

    type("a/b");
    await tick();
    expect(renameButton().disabled).toBe(true);
  });

  it("disables Rename when the name trims to empty", async () => {
    mountDialog();
    await tick();

    type("   ");
    await tick();
    expect(renameButton().disabled).toBe(true);
  });

  it("shows the error message when provided", async () => {
    mountDialog({ error: "“x.md” already exists in this folder." });
    await tick();
    const err = target.querySelector('[role="alert"]');
    expect(err?.textContent).toBe("“x.md” already exists in this folder.");
    expect(target.querySelector(".preview")).toBeNull();
  });

  it("Escape cancels", async () => {
    const { onCancel } = mountDialog();
    await tick();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("overlay click cancels, dialog click does not", async () => {
    const { onCancel } = mountDialog();
    await tick();

    const overlay = target.querySelector(".overlay")!;
    fireEvent.click(overlay);
    expect(onCancel).toHaveBeenCalledTimes(1);

    const dialog = target.querySelector(".dialog")!;
    fireEvent.click(dialog);
    expect(onCancel).toHaveBeenCalledTimes(1); // unchanged
  });
});
