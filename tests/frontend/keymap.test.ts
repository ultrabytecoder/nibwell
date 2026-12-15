import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { createExtensions } from "$lib/tiptap/editor";

function makeEditor(md: string): Editor {
  return new Editor({ extensions: createExtensions(), content: md });
}

/**
 * Simulate a keydown on the editor. Returns true when the keymap handled
 * the event (i.e. called preventDefault).
 */
function press(e: Editor, key: string, over: Partial<KeyboardEvent> = {}): boolean {
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...over });
  return !e.view.dom.dispatchEvent(ev);
}

const mod = { ctrlKey: true };
const modShift = { ctrlKey: true, shiftKey: true };

describe("editor keymap (spec shortcuts)", () => {
  let e: Editor | null = null;

  afterEach(() => {
    e?.destroy();
    e = null;
    vi.unstubAllGlobals();
  });

  it("Mod-Shift-1..6 toggles heading levels", () => {
    e = makeEditor("para");
    expect(press(e, "1", modShift)).toBe(true);
    expect(e.state.doc.firstChild?.type.name).toBe("heading");
    expect(e.state.doc.firstChild?.attrs.level).toBe(1);

    // Toggle the same level off, then level 3 on.
    press(e, "1", modShift);
    expect(e.state.doc.firstChild?.type.name).toBe("paragraph");
    press(e, "3", modShift);
    expect(e.state.doc.firstChild?.type.name).toBe("heading");
    expect(e.state.doc.firstChild?.attrs.level).toBe(3);
  });

  it("Mod-Shift-x toggles a task item", () => {
    e = makeEditor("todo");
    expect(press(e, "x", modShift)).toBe(true);
    expect(e.state.doc.firstChild?.type.name).toBe("taskList");

    // Toggle back off.
    press(e, "x", modShift);
    expect(e.state.doc.firstChild?.type.name).toBe("paragraph");
  });

  it("Mod-Shift-q toggles a blockquote", () => {
    e = makeEditor("quote me");
    expect(press(e, "q", modShift)).toBe(true);
    expect(e.state.doc.firstChild?.type.name).toBe("blockquote");
    press(e, "q", modShift);
    expect(e.state.doc.firstChild?.type.name).toBe("paragraph");
  });

  it("Mod-Shift-c toggles a code block", () => {
    e = makeEditor("code");
    expect(press(e, "c", modShift)).toBe(true);
    expect(e.state.doc.firstChild?.type.name).toBe("codeBlock");
  });

  it("built-in Mod-b bold still works", () => {
    e = makeEditor("plain");
    e.view.dispatch(e.view.state.tr.setSelection(TextSelection.create(e.view.state.doc, 1, 6)));
    expect(press(e, "b", mod)).toBe(true);
    let bolded = false;
    e.state.doc.descendants((n) => {
      if (n.isText && n.text === "plain" && n.marks.some((m) => m.type.name === "bold"))
        bolded = true;
      return true;
    });
    expect(bolded).toBe(true);
  });

  it("Mod-k sets a link on the selection (prompt stubbed)", () => {
    e = makeEditor("hello world");
    vi.stubGlobal("prompt", () => "https://example.com");
    e.view.dispatch(e.view.state.tr.setSelection(TextSelection.create(e.view.state.doc, 1, 6)));
    expect(press(e, "k", mod)).toBe(true);
    let href: string | null = null;
    e.state.doc.descendants((n) => {
      n.marks.forEach((m) => {
        if (m.type.name === "link") href = String(m.attrs.href);
      });
      return true;
    });
    expect(href).toBe("https://example.com");
  });

  it("Mod-k canceled (prompt null) does nothing", () => {
    e = makeEditor("hello world");
    vi.stubGlobal("prompt", () => null);
    e.view.dispatch(e.view.state.tr.setSelection(TextSelection.create(e.view.state.doc, 1, 6)));
    press(e, "k", mod);
    let links = 0;
    e.state.doc.descendants((n) => {
      n.marks.forEach((m) => {
        if (m.type.name === "link") links++;
      });
      return true;
    });
    expect(links).toBe(0);
  });

  it("unmatched mod combos are not consumed", () => {
    e = makeEditor("plain");
    // No binding for Mod-j.
    expect(press(e, "j", mod)).toBe(false);
  });
});
