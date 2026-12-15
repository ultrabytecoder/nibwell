import { afterEach, describe, expect, it } from "vitest";

import { getFocusables, trapFocus } from "$lib/utils/focus-trap";

let root: HTMLElement | null = null;

function setup(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  document.body.appendChild(el);
  root = el;
  return el;
}

function keydown(target: HTMLElement, key: string, shift = false): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  Object.defineProperty(e, "shiftKey", { value: shift });
  target.dispatchEvent(e);
  return e;
}

afterEach(() => {
  root?.remove();
  root = null;
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
});

describe("getFocusables", () => {
  it("returns focusable elements in DOM order, skipping disabled and tabindex=-1", () => {
    const el = setup(`<button id="a"></button>
      <input id="b" />
      <button id="c" disabled></button>
      <div id="d" tabindex="-1"></div>
      <a id="e" href="x"></a>
      <span id="f"></span>`);
    expect(getFocusables(el).map((n) => n.id)).toEqual(["a", "b", "e"]);
  });
});

describe("trapFocus", () => {
  it("focuses the first focusable element on apply", () => {
    const el = setup(`<button id="a"></button><button id="b"></button>`);
    trapFocus(el);
    expect(document.activeElement?.id).toBe("a");
  });

  it("honors the initial selector", () => {
    const el = setup(`<button id="a"></button><button id="b"></button>`);
    trapFocus(el, { initial: "#b" });
    expect(document.activeElement?.id).toBe("b");
  });

  it("does not steal focus that is already inside the container", () => {
    const el = setup(`<button id="a"></button><button id="b"></button>`);
    el.querySelector<HTMLButtonElement>("#b")!.focus();
    trapFocus(el);
    expect(document.activeElement?.id).toBe("b");
  });

  it("Tab on the last element wraps to the first", () => {
    const el = setup(`<button id="a"></button><button id="b"></button>`);
    trapFocus(el);
    const b = el.querySelector<HTMLButtonElement>("#b")!;
    b.focus();
    const e = keydown(b, "Tab");
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe("a");
  });

  it("Shift+Tab on the first element wraps to the last", () => {
    const el = setup(`<button id="a"></button><button id="b"></button>`);
    trapFocus(el);
    const a = el.querySelector<HTMLButtonElement>("#a")!;
    const e = keydown(a, "Tab", true);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe("b");
  });

  it("Tab in the middle passes through (native order)", () => {
    const el = setup(`<button id="a"></button><button id="b"></button><button id="c"></button>`);
    trapFocus(el);
    const b = el.querySelector<HTMLButtonElement>("#b")!;
    b.focus();
    const e = keydown(b, "Tab");
    expect(e.defaultPrevented).toBe(false);
  });

  it("Tab from outside the container lands on the first element", () => {
    const outer = document.createElement("button");
    document.body.appendChild(outer);
    const el = setup(`<button id="a"></button><button id="b"></button>`);
    trapFocus(el);
    outer.focus();
    const b = el.querySelector<HTMLButtonElement>("#b")!;
    const e = keydown(b, "Tab");
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe("a");
    outer.remove();
  });

  it("with no focusable children, Tab focuses the container itself", () => {
    const el = setup(`<div id="box" tabindex="-1"><span>text</span></div>`);
    const box = el.querySelector<HTMLElement>("#box")!;
    trapFocus(box);
    box.focus();
    const e = keydown(box, "Tab");
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(box);
  });

  it("destroy() stops trapping (Tab is no longer intercepted)", () => {
    const el = setup(`<button id="a"></button><button id="b"></button>`);
    const api = trapFocus(el);
    api.destroy();
    const b = el.querySelector<HTMLButtonElement>("#b")!;
    b.focus();
    const e = keydown(b, "Tab");
    expect(e.defaultPrevented).toBe(false);
  });
});
