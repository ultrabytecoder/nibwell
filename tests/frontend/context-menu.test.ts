import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";
import { fireEvent } from "@testing-library/svelte";
import ContextMenu from "$lib/components/Common/ContextMenu.svelte";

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

const ITEMS = [
  { id: "new-file", label: "New File…" },
  { id: "new-folder", label: "New Folder…" },
];

interface MenuProps {
  x: number;
  y: number;
  items: { id: string; label: string }[];
  onSelect: (id: string) => void;
  onClose: () => void;
}

function mountMenu(overrides: Partial<MenuProps> = {}) {
  const onClose = vi.fn();
  const onSelect = vi.fn();
  component = mount(ContextMenu, {
    target,
    props: {
      x: 100,
      y: 120,
      items: ITEMS,
      onSelect,
      onClose,
      ...overrides,
    },
  });
  return { onClose, onSelect };
}

describe("ContextMenu", () => {
  it("renders the given items in a menu", async () => {
    mountMenu();
    await tick();

    expect(target.querySelector('[role="menu"]')).not.toBeNull();
    const items = target.querySelectorAll('[role="menuitem"]');
    expect(items.length).toBe(2);
    expect(items[0].textContent).toBe("New File…");
    expect(items[1].textContent).toBe("New Folder…");
  });

  it("selecting an item reports the id BEFORE closing the menu", async () => {
    // Contract: page handlers read their own state (e.g. which folder the
    // menu belongs to) inside onSelect, so onClose must not run first.
    const calls: string[] = [];
    component = mount(ContextMenu, {
      target,
      props: {
        x: 100,
        y: 120,
        items: ITEMS,
        onSelect: (id) => {
          calls.push(`select:${id}`);
        },
        onClose: () => calls.push("close"),
      },
    });
    await tick();

    fireEvent.click(target.querySelectorAll('[role="menuitem"]')[0]);

    expect(calls).toEqual(["select:new-file", "close"]);
  });

  it("Escape closes the menu", async () => {
    const { onClose } = mountMenu();
    await tick();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a click outside the menu closes it", async () => {
    const { onClose } = mountMenu();
    await tick();

    // A document-level click: the event target (document's <html> or body)
    // is not inside the menu.
    fireEvent.click(document.body);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not close on a click inside the menu itself", async () => {
    const { onClose } = mountMenu();
    await tick();

    const menu = target.querySelector('[role="menu"]')!;
    fireEvent.click(menu);

    expect(onClose).not.toHaveBeenCalled();
  });
});
