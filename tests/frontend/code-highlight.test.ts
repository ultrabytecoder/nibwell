import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { createEditor } from "$lib/tiptap/editor";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const codeThemeCss = () => readFileSync(path.join(root, "src", "code-theme.css"), "utf8");

describe("code block highlighting (Phase 1: shared hljs-v11 theme)", () => {
  it("code-theme.css is fully scoped: no .token.*, no bare selectors", () => {
    const css = codeThemeCss();
    expect(css).not.toContain(".token.");

    // Strip comments, then every comma-separated selector of every rule
    // must be scoped to a container.
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...noComments.matchAll(/([^{}]+)\{[^{}]*\}/g)];
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      for (const raw of rule[1].split(",")) {
        const sel = raw.trim();
        if (!sel) continue;
        expect(
          sel.startsWith(".tiptap-editor") ||
            sel.startsWith(".markdown") ||
            sel.startsWith(':root[data-theme="dark"]'),
          `unscoped selector: ${sel}`,
        ).toBe(true);
      }
    }
  });

  it("editor emits hljs-* spans that the theme covers", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = createEditor({ element: el, content: "```js\nconst x = 1;\n```\n" });
    const code = el.querySelector("code") as HTMLElement;
    expect(code?.classList.contains("language-js")).toBe(true);
    expect(code?.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(code?.querySelector(".hljs-number")?.textContent).toBe("1");
    expect(code?.querySelector(".token")).toBeNull();

    // Every prefixed class the extension emits on a span must be covered by
    // a selector in code-theme.css (guards against future hljs class drift).
    // Raw (unprefixed) secondary classes like "function_" are styled through
    // their main class (e.g. .hljs-title) and are skipped here.
    const css = codeThemeCss();
    for (const span of code!.querySelectorAll("span")) {
      for (const c of span.classList) {
        if (!c.startsWith("hljs-")) continue;
        expect(css, `emitted class .${c} not covered by code-theme.css`).toContain(`.${c}`);
      }
    }
    e.destroy();
    el.remove();
  });

  it("highlights python functions via .hljs-title (hljs v11 compound class)", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = createEditor({ element: el, content: "```python\ndef f():\n    return 42\n```\n" });
    const code = el.querySelector("code") as HTMLElement;
    const title = code?.querySelector(".hljs-title");
    expect(title?.textContent).toBe("f");
    // hljs v11: function name = "hljs-title" + raw (unprefixed) "function_".
    expect(title?.className).toBe("hljs-title function_");
    e.destroy();
    el.remove();
  });

  it("unknown fence language falls back to auto-detect without crashing", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = createEditor({ element: el, content: "```foobarlang\nconst x = 1;\n```\n" });
    const code = el.querySelector("code") as HTMLElement;
    expect(code).toBeTruthy();
    e.destroy();
    el.remove();
  });
});
