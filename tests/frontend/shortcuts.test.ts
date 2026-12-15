import { describe, expect, it } from "vitest";
import {
  findShortcut,
  fromEvent,
  matches,
  parseKeys,
  type KeyState,
  type ShortcutDef,
} from "$lib/utils/shortcuts";

function ks(over: Partial<KeyState> = {}): KeyState {
  return { key: "", mod: false, shift: false, alt: false, ...over };
}

function fakeEvent(over: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: "",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...over,
  } as KeyboardEvent;
}

describe("parseKeys", () => {
  it("parses plain keys", () => {
    expect(parseKeys("Tab")).toEqual({ mod: false, shift: false, alt: false, key: "tab" });
  });

  it("parses Mod+key and treats ctrl/meta as Mod", () => {
    expect(parseKeys("Mod+S")).toEqual({ mod: true, shift: false, alt: false, key: "s" });
    expect(parseKeys("Ctrl+S")).toEqual({ mod: true, shift: false, alt: false, key: "s" });
    expect(parseKeys("Meta+S")).toEqual({ mod: true, shift: false, alt: false, key: "s" });
  });

  it("parses combined modifiers in any order", () => {
    expect(parseKeys("Shift+Alt+Mod+P")).toEqual({
      mod: true,
      shift: true,
      alt: true,
      key: "p",
    });
  });

  it("parses symbol keys (Mod+,) and words (Mod+Tab)", () => {
    expect(parseKeys("Mod+,")?.key).toBe(",");
    expect(parseKeys("Mod+Tab")?.key).toBe("tab");
  });

  it("is case-insensitive on both parts", () => {
    expect(parseKeys("mod+shift+p")).toEqual({
      mod: true,
      shift: true,
      alt: false,
      key: "p",
    });
  });

  it("returns null for malformed specs", () => {
    expect(parseKeys("")).toBeNull();
    expect(parseKeys("+")).toBeNull();
    expect(parseKeys("++")).toBeNull();
  });
});

describe("matches", () => {
  it("matches Mod+letter with either ctrl or meta", () => {
    expect(matches(ks({ key: "s", mod: true }), "Mod+S")).toBe(true);
    const ctrl = fromEvent(fakeEvent({ key: "S", ctrlKey: true }));
    const meta = fromEvent(fakeEvent({ key: "S", metaKey: true }));
    expect(matches(ctrl, "Mod+S")).toBe(true);
    expect(matches(meta, "Mod+S")).toBe(true);
  });

  it("rejects when a required modifier is missing or extra", () => {
    expect(matches(ks({ key: "s" }), "Mod+S")).toBe(false);
    expect(matches(ks({ key: "s", mod: true }), "S")).toBe(false);
    expect(matches(ks({ key: "s", mod: true, shift: true }), "Mod+S")).toBe(false);
    expect(matches(ks({ key: "s", mod: true }), "Mod+Shift+S")).toBe(false);
  });

  it("matches symbol and word keys", () => {
    // KeyState.key is already lower-cased (fromEvent does that).
    expect(matches(ks({ key: ",", mod: true }), "Mod+,")).toBe(true);
    expect(matches(ks({ key: "tab", mod: true }), "Mod+Tab")).toBe(true);
  });

  it("lowercases the pressed key before comparing", () => {
    // Ctrl+Shift+S reports e.key "S"; fromEvent lowercases it, so the
    // shifted spec (not "Mod+S") must match.
    const e = fakeEvent({ key: "S", ctrlKey: true, shiftKey: true });
    expect(matches(fromEvent(e), "Mod+Shift+S")).toBe(true);
    expect(matches(fromEvent(e), "Mod+S")).toBe(false);
  });

  it("never matches a malformed spec", () => {
    expect(matches(ks({ key: "s", mod: true }), "+")).toBe(false);
  });
});

describe("findShortcut", () => {
  const defs: ShortcutDef[] = [
    { id: "save", label: "Save", category: "File", keys: "Mod+S", run: () => {} },
    { id: "saveAs", label: "Save As", category: "File", keys: "Mod+Shift+S", run: () => {} },
    { id: "palette", label: "Command Palette", category: "General", keys: "Mod+P", run: () => {} },
  ];

  it("returns the first matching def", () => {
    expect(findShortcut(fakeEvent({ key: "S", ctrlKey: true }), defs)?.id).toBe("save");
    expect(findShortcut(fakeEvent({ key: "S", metaKey: true, shiftKey: true }), defs)?.id).toBe(
      "saveAs",
    );
    expect(findShortcut(fakeEvent({ key: "p", ctrlKey: true }), defs)?.id).toBe("palette");
  });

  it("returns null when nothing matches", () => {
    expect(findShortcut(fakeEvent({ key: "S", altKey: true }), defs)).toBeNull();
    expect(findShortcut(fakeEvent({ key: "x", ctrlKey: true }), defs)).toBeNull();
  });

  it("returns the first def for ambiguous specs", () => {
    const ambiguous: ShortcutDef[] = [
      { id: "a", label: "A", category: "c", keys: "Mod+K", run: () => {} },
      { id: "b", label: "B", category: "c", keys: "Mod+K", run: () => {} },
    ];
    expect(findShortcut(fakeEvent({ key: "k", ctrlKey: true }), ambiguous)?.id).toBe("a");
  });
});
