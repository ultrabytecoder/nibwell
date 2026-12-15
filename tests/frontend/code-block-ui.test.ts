import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";

import EditorToolbar from "$lib/components/Editor/EditorToolbar.svelte";
import { createEditor, getMarkdown } from "$lib/tiptap/editor";
import { normalizeLanguage } from "$lib/tiptap/utils/code-languages";

describe("normalizeLanguage", () => {
  it("resolves common aliases to canonical names", () => {
    expect(normalizeLanguage("js")).toBe("javascript");
    expect(normalizeLanguage("py")).toBe("python");
    expect(normalizeLanguage("yml")).toBe("yaml");
    expect(normalizeLanguage("ts")).toBe("typescript");
  });

  it("returns '' for null/empty and lowercases unknown custom languages", () => {
    expect(normalizeLanguage(null)).toBe("");
    expect(normalizeLanguage(undefined)).toBe("");
    expect(normalizeLanguage("")).toBe("");
    expect(normalizeLanguage("   ")).toBe("");
    expect(normalizeLanguage("FoobarLang")).toBe("foobarlang");
    expect(normalizeLanguage("javascript")).toBe("javascript");
  });
});

describe("code block NodeView chrome", () => {
  let el: HTMLDivElement;

  beforeEach(() => {
    el = document.createElement("div");
    document.body.appendChild(el);
  });

  afterEach(() => {
    el.remove();
  });

  it("renders the wrapper and language select; changing it updates the fence", () => {
    const e = createEditor({ element: el, content: "```js\nconst x = 1;\n```\n" });
    try {
      expect(el.querySelector(".code-block-wrapper")).toBeTruthy();
      const select = el.querySelector<HTMLSelectElement>(".code-lang-select");
      expect(select?.value).toBe("javascript"); // alias js -> canonical name

      select!.value = "python";
      select!.dispatchEvent(new Event("change"));

      expect(getMarkdown(e)).toContain("```python");
      expect(select!.value).toBe("python"); // re-synced by the NodeView update()
      expect((el.querySelector("code") as HTMLElement).className).toBe("language-python");
    } finally {
      e.destroy();
    }
  });

  it("copies the code text to the clipboard and shows 'Copied'", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const e = createEditor({ element: el, content: "```js\nconst x = 1;\n```\n" });
    try {
      const copyBtn = el.querySelector<HTMLButtonElement>(".code-copy-btn");
      expect(copyBtn?.textContent).toBe("Copy");
      copyBtn!.click();
      await new Promise((r) => setTimeout(r, 0));
      expect(writeText).toHaveBeenCalledWith("const x = 1;");
      expect(copyBtn!.textContent).toBe("Copied");
    } finally {
      e.destroy();
    }
  });
});

describe("EditorToolbar language select", () => {
  it("appears for an active code block and updates the block language", async () => {
    const editorEl = document.createElement("div");
    document.body.appendChild(editorEl);
    const target = document.createElement("div");
    document.body.appendChild(target);
    const e = createEditor({ element: editorEl, content: "```js\nconst x = 1;\n```\n" });
    e.commands.focus();
    let toolbar: unknown;
    try {
      toolbar = mount(EditorToolbar, { target, props: { editor: e } });
      await tick();

      const select = target.querySelector<HTMLSelectElement>("select.tb-select");
      expect(select).toBeTruthy();
      expect(select?.value).toBe("javascript");

      select!.value = "python";
      // bubbles: Svelte 5 delegates onchange to the component root.
      select!.dispatchEvent(new Event("change", { bubbles: true }));
      await tick();

      expect(getMarkdown(e)).toContain("```python");
    } finally {
      unmount(toolbar as Parameters<typeof unmount>[0]);
      e.destroy();
      target.remove();
      editorEl.remove();
    }
  });
});
