import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mount, tick, unmount } from "svelte";
import TextHarness from "./TextHarness.svelte";
import { TextHolder } from "./text-holder.svelte";

let target: HTMLDivElement;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let component: any;

function ta(): HTMLTextAreaElement {
  const el = target.querySelector("textarea");
  if (!el) throw new Error("textarea not rendered");
  return el;
}

function mountHolder(initial: string, tabSize?: number): TextHolder {
  const holder = new TextHolder(initial);
  component = mount(TextHarness, { target, props: { holder, tabSize } });
  return holder;
}

beforeEach(() => {
  target = document.createElement("div");
  document.body.appendChild(target);
});

afterEach(() => {
  unmount(component);
  target.remove();
});

describe("TextEditor", () => {
  it("renders the initial content", async () => {
    mountHolder("hello");
    await tick();
    expect(ta().value).toBe("hello");
  });

  it("calls onUpdate with the new value on input", async () => {
    const holder = mountHolder("hello");
    await tick();
    const el = ta();
    el.value = "hello world";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect(holder.calls).toEqual(["hello world"]);
    // The holder adopts the typed text (mirrors SessionStore.applyUpdate).
    expect(holder.content).toBe("hello world");
  });

  it("syncs external content changes into the textarea", async () => {
    const holder = mountHolder("hello");
    await tick();
    holder.content = "changed externally";
    await tick();
    expect(ta().value).toBe("changed externally");
  });

  it("clamps the cursor when external content shrinks", async () => {
    const holder = mountHolder("hello world");
    await tick();
    const el = ta();
    el.setSelectionRange(11, 11); // caret at the end
    // External reload replaces the text with something shorter.
    holder.content = "hi";
    await tick();
    expect(el.value).toBe("hi");
    // Caret must land inside the new text, not past its end.
    expect(el.selectionStart).toBeLessThanOrEqual(2);
  });

  it("does not clobber user input echoed back through the content prop", async () => {
    // Real flow: onInput -> onUpdate -> holder.apply -> content prop (same
    // string) -> $effect must be a no-op (lastPushed === content).
    const holder = mountHolder("hello");
    await tick();
    const el = ta();
    el.value = "hello!";
    el.setSelectionRange(6, 6);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    // Not reset to the old value; caret preserved.
    expect(el.value).toBe("hello!");
    expect(el.selectionStart).toBe(6);
    expect(holder.calls).toEqual(["hello!"]);
  });

  it("Tab key inserts tabSize spaces at the caret and moves the caret", async () => {
    mountHolder("a\nb", 4);
    await tick();
    const el = ta();
    el.setSelectionRange(1, 1);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    await tick();
    expect(el.value).toBe("a    \nb");
    expect(el.selectionStart).toBe(5);
  });

  it("Shift+Tab does not insert spaces", async () => {
    mountHolder("a\nb", 4);
    await tick();
    const el = ta();
    el.setSelectionRange(1, 1);
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
    );
    await tick();
    expect(el.value).toBe("a\nb");
  });
});
