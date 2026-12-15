import { describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";

import { createExtensions } from "$lib/tiptap/editor";
import { getMarkdown, setMarkdown } from "$lib/tiptap/serialize";

function makeEditor(md: string): Editor {
  return new Editor({ extensions: createExtensions(), content: md });
}

/**
 * md → doc → md1 → doc' → md2. The second pass must be stable
 * (idempotent), and both passes must preserve structure.
 */
function roundTrip(md: string): { md1: string; md2: string } {
  const e1 = makeEditor(md);
  const md1 = getMarkdown(e1);
  const e2 = makeEditor(md1);
  const md2 = getMarkdown(e2);
  e1.destroy();
  e2.destroy();
  return { md1, md2 };
}

const fixtures: Array<[name: string, md: string, expectInMd1: string[]]> = [
  ["headings", "# H1\n\n## H2\n\n### H3", ["# H1", "## H2", "### H3"]],
  ["paragraphs", "One.\n\nTwo.", ["One.", "Two."]],
  [
    "bold italic",
    "This is **bold** and *italic* and ~~strike~~.",
    ["**bold**", "*italic*", "~~strike~~"],
  ],
  ["inline code", "Use `foo()` here.", ["`foo()`"]],
  ["bullet list", "- a\n- b\n- c", ["- a", "- b", "- c"]],
  ["nested list", "- a\n  - a1\n  - a2\n- b", ["- a", "- b", "a1", "a2"]],
  ["ordered list", "1. first\n2. second\n3. third", ["1. first", "2. second", "3. third"]],
  ["task list", "- [ ] open\n- [x] done", ["[ ] open", "[x] done"]],
  ["code fence", "```js\nconst x = 1;\n```", ["```js", "const x = 1;"]],
  ["link", "[Example](https://example.com)", ["[Example](https://example.com)"]],
  ["autolink", "Visit https://tauri.app now.", ["tauri.app"]],
  ["image", "![alt text](img/pic.png)", ["![alt text](img/pic.png)"]],
  ["blockquote", "> First line\n>\n> Second line", ["> First line", "> Second line"]],
  ["hr", "Text\n\n---\n\nMore", ["---"]],
  ["table", "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |", ["| A | B |", "| 1 | 2 |", "| 3 | 4 |"]],
  [
    "mixed document",
    [
      "# Title",
      "",
      "Intro with **bold** and a [link](https://x.dev).",
      "",
      "## List",
      "",
      "- one",
      "- two",
      "",
      "```sh",
      "echo hi",
      "```",
      "",
      "> A quote.",
      "",
      "| k | v |",
      "|---|---|",
      "| 1 | 2 |",
    ].join("\n"),
    ["# Title", "## List", "```sh", "> A quote.", "| k | v |"],
  ],
  // --- P6: rich content -------------------------------------------------
  ["inline math", "Text with $E=mc^2$ inline.", ["$E=mc^2$"]],
  ["display math", "Before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nAfter", ["$$", "\\int_0^1 x\\,dx"]],
  [
    "footnotes",
    "A claim.[^1] And more.[^2]\n\n[^1]: The **source**.\n\n[^2]: Another one.",
    ["[^1]", "[^2]", "[^1]: The **source**.", "[^2]: Another one."],
  ],
  // Regression: a single-word definition used to be swallowed by
  // markdown-it's link-reference rule (`[^id]: Existing.` looks like a
  // link reference definition).
  ["footnote single-word def", "First.[^9]\n\n[^9]: Existing.", ["[^9]", "[^9]: Existing."]],
  [
    "table alignment",
    "| A | B | C |\n|:--|:-:|--:|\n| 1 | 2 | 3 |",
    ["| :--- | :---: | ---: |", "| 1 | 2 | 3 |"],
  ],
  [
    "image block",
    "Before\n\n![alt](assets/pic.png)\n\nAfter",
    ["Before", "![alt](assets/pic.png)", "After"],
  ],
  // The stored src is a URL: markdown-it percent-encodes the space and the
  // serializer emits the plain (already URL-safe) form. A literal `%XX` in
  // a filename must be double-encoded (`%25`) so it is not decoded.
  [
    "image path with spaces",
    "Before\n\n![alt](<my file.png>)\n\nAfter",
    ["Before", "![alt](my%20file.png)", "After"],
  ],
  ["image path with literal %20", "![a](100%2520report.png)", ["![a](100%2520report.png)"]],
  ["image path with parens", "![a](<a(b).png>)", ["![a](<a(b).png>)"]],
  // Regression (P1-1): a single-line $$...$$ must parse as display math
  // (normalized to the multi-line form on serialize, stable on re-parse).
  ["single-line display math", "Before\n\n$$x^2$$\n\nAfter", ["Before", "x^2", "After"]],
  // Markdown-escaped LaTeX (`\_`): stored raw, re-serialized verbatim, so the
  // file content is byte-stable across open/save cycles.
  [
    "escaped display math",
    "Before\n\n$$RRF\\_Score(d \\in D) = \\sum\\_{m \\in M} \\frac{1}{k + r_m(d)}$$\n\nAfter",
    ["Before", "RRF\\_Score(d \\in D) = \\sum\\_{m \\in M} \\frac{1}{k + r_m(d)}", "After"],
  ],
  ["escaped inline math", "The $RRF\\_Score(d)$ formula.", ["$RRF\\_Score(d)$"]],
  // --- Mermaid diagrams ----------------------------------------------------
  [
    "mermaid flowchart",
    "```mermaid\ngraph TD\n    A --> B\n```",
    ["```mermaid", "graph TD", "A --> B"],
  ],
  [
    "mermaid sequence with quotes and angle brackets",
    '```mermaid\nsequenceDiagram\n    Alice->>Bob: Hello "world"\n    Bob-->>Alice: <note>\n```',
    ["```mermaid", 'Alice->>Bob: Hello "world"', "Bob-->>Alice: <note>"],
  ],
  [
    "mermaid blank line inside fence",
    "```mermaid\ngraph TD\n    A --> B\n\n    B --> C\n```",
    ["```mermaid", "A --> B", "B --> C"],
  ],
  ["mermaid empty fence", "```mermaid\n```", ["```mermaid"]],
  [
    "mermaid surrounded by content",
    "Before.\n\n```mermaid\ngraph LR\n    X --> Y\n```\n\nAfter.",
    ["Before.", "```mermaid", "After."],
  ],
  [
    "mermaid multiple diagrams",
    "```mermaid\ngraph TD\n    A --> B\n```\n\n```mermaid\ngraph TD\n    C --> D\n```",
    ["A --> B", "C --> D"],
  ],
  // %%{init}%% directives must round-trip verbatim (rendering strips them,
  // the document does not).
  [
    "mermaid init directive",
    "```mermaid\n%%{init: {'theme': 'dark'}}%%\ngraph TD\n    A --> B\n```",
    ["%%{init: {'theme': 'dark'}}%%", "graph TD"],
  ],
  [
    "mermaid and other fences",
    "```mermaid\ngraph TD\n    A --> B\n```\n\n```python\nprint('hello')\n```",
    ["```mermaid", "```python", "print('hello')"],
  ],
  [
    "rich document",
    [
      "# Title",
      "",
      "Inline $a+b$ math and a ref[^1].",
      "",
      "Before image",
      "",
      "![alt](assets/pic.png)",
      "",
      "After image",
      "",
      "## Display",
      "",
      "$$",
      "\\int_0^1 x\\,dx",
      "$$",
      "",
      "| L | C | R |",
      "|:--|:-:|--:|",
      "| 1 | 2 | 3 |",
      "",
      "```js",
      "const x = 1;",
      "```",
      "",
      "[^1]: The **source**.",
    ].join("\n"),
    [
      "# Title",
      "$a+b$",
      "[^1]: The **source**.",
      "![alt](assets/pic.png)",
      "| :--- | :---: | ---: |",
      "```js",
    ],
  ],
];

describe("markdown round-trip", () => {
  for (const [name, md, tokens] of fixtures) {
    it(`round-trips: ${name}`, () => {
      const { md1, md2 } = roundTrip(md);
      // Stable after the first normalization.
      expect(md2.trim()).toBe(md1.trim());
      // Structure survived.
      for (const t of tokens) expect(md1).toContain(t);
    });
  }

  it("setContent re-parses markdown", () => {
    const e = makeEditor("");
    setMarkdown(e, "# Changed\n\n- x");
    expect(getMarkdown(e)).toContain("# Changed");
    expect(getMarkdown(e)).toContain("- x");
    e.destroy();
  });

  it("produces empty markdown for empty document", () => {
    const e = makeEditor("");
    expect(getMarkdown(e).trim()).toBe("");
    e.destroy();
  });

  it("keeps list-like numbering in prose as a paragraph", () => {
    const { md1 } = roundTrip("In step 1. you press 2. buttons");
    expect(md1).not.toMatch(/^\d+\./m);
  });
});
