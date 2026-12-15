import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";
import { fireEvent } from "@testing-library/svelte";
import NewFileDialog from "$lib/components/Common/NewFileDialog.svelte";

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

function mountDialog(overrides: Partial<{ dirLabel: string }> = {}) {
  const onCreate = vi.fn();
  const onCancel = vi.fn();
  component = mount(NewFileDialog, {
    target,
    props: {
      dirLabel: "projects",
      onCreate,
      onCancel,
      ...overrides,
    },
  });
  return { onCreate, onCancel };
}

function input(): HTMLInputElement {
  return target.querySelector('input[aria-label="File name"]')!;
}

/** Set the input value and fire the `input` event (Svelte 5 bind:value). */
function type(value: string) {
  const el = input();
  el.value = value;
  fireEvent.input(el);
}

function createButton(): HTMLButtonElement {
  return target.querySelector('button[type="submit"]')!;
}

describe("NewFileDialog", () => {
  it("shows the target folder", async () => {
    mountDialog({ dirLabel: "my folder" });
    await tick();
    expect(target.querySelector(".hint")?.textContent).toContain("my folder");
  });

  it("Create is disabled for an empty name", async () => {
    mountDialog();
    await tick();
    expect(createButton().disabled).toBe(true);
  });

  it("creates with the trimmed name on submit", async () => {
    const { onCreate, onCancel } = mountDialog();
    await tick();

    type("  notes  ");
    await tick();
    expect(createButton().disabled).toBe(false);

    fireEvent.submit(target.querySelector("form")!);

    expect(onCreate).toHaveBeenCalledWith("notes");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("previews the .md default for names without an extension", async () => {
    mountDialog();
    await tick();

    type("notes");
    await tick();
    expect(target.querySelector(".preview")?.textContent).toBe("notes.md");

    type("notes.txt");
    await tick();
    expect(target.querySelector(".preview")?.textContent).toBe("notes.txt");
  });

  it("disables Create for names containing a separator", async () => {
    mountDialog();
    await tick();

    type("a/b");
    await tick();
    expect(createButton().disabled).toBe(true);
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
