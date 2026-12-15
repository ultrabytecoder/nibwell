import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { DOMParser, Fragment, Slice } from "@tiptap/pm/model";

import { createExtensions } from "$lib/tiptap/editor";
import { getMarkdown } from "$lib/tiptap/serialize";
import {
  encodeRelPath,
  getImageBaseDir,
  imageMarkdownString,
  resolveImageSrc,
  setImageBaseDir,
} from "$lib/tiptap/extensions/image-local";
import {
  findMathSpans,
  mathPasteRepairPlugin,
  normalizeMathLatex,
  renderMath,
  repairDoubledBackslashes,
} from "$lib/tiptap/extensions/math";

type WindowWithInternals = Window & {
  __TAURI_INTERNALS__?: { convertFileSrc?: (p: string, proto?: string) => string };
};

function makeEditor(md: string, element?: HTMLElement): Editor {
  return new Editor({
    element,
    extensions: createExtensions(),
    content: md,
  });
}

/** Invoke the paste-repair plugin's transformPasted prop with its `this`. */
function transformedPaste(slice: Slice, view: Editor["view"]): Slice {
  const plugin = mathPasteRepairPlugin();
  return plugin.props.transformPasted!.call(plugin, slice, view, true);
}

/** Invoke the paste-repair plugin's transformPastedHTML prop with its `this`. */
function injectedMathHtml(html: string, view: Editor["view"]): string {
  const plugin = mathPasteRepairPlugin();
  return plugin.props.transformPastedHTML!.call(plugin, html, view);
}

afterEach(() => {
  setImageBaseDir(null);
  delete (window as WindowWithInternals).__TAURI_INTERNALS__;
});

describe("resolveImageSrc", () => {
  it("passes through remote, data and blob URLs", () => {
    expect(resolveImageSrc("https://example.com/x.png", "/docs")).toBe("https://example.com/x.png");
    expect(resolveImageSrc("http://example.com/x.png", "/docs")).toBe("http://example.com/x.png");
    expect(resolveImageSrc("data:image/png;base64,AA", "/docs")).toBe("data:image/png;base64,AA");
    expect(resolveImageSrc("blob:abc", "/docs")).toBe("blob:abc");
  });

  it("joins a relative path with the document dir (plain path outside Tauri)", () => {
    expect(resolveImageSrc("assets/pic.png", "/docs/dir")).toBe("/docs/dir/assets/pic.png");
  });

  it("normalizes backslashes and trailing slashes", () => {
    expect(resolveImageSrc("assets\\pic.png", "C:\\docs\\dir\\")).toBe(
      "C:/docs/dir/assets/pic.png",
    );
  });

  it("uses convertFileSrc when Tauri internals are present", () => {
    const w = window as WindowWithInternals;
    w.__TAURI_INTERNALS__ = {
      convertFileSrc: (p, proto) => `${proto ?? "asset"}://localhost/${encodeURIComponent(p)}`,
    };
    expect(resolveImageSrc("assets/pic.png", "/docs/dir")).toBe(
      "asset://localhost/%2Fdocs%2Fdir%2Fassets%2Fpic.png",
    );
  });

  it("returns the src unchanged without a base dir", () => {
    expect(resolveImageSrc("assets/pic.png", null)).toBe("assets/pic.png");
    expect(resolveImageSrc(null, "/docs")).toBe(null);
    expect(resolveImageSrc(undefined, "/docs")).toBe(null);
  });

  it("tracks the module-level base dir", () => {
    setImageBaseDir("/base");
    expect(getImageBaseDir()).toBe("/base");
    expect(resolveImageSrc("a.png")).toBe("/base/a.png");
    setImageBaseDir(null);
    expect(getImageBaseDir()).toBe(null);
  });
});

describe("normalizeMathLatex (Markdown escapes in math)", () => {
  it("unescapes \\\\_: the subscript case (RRF formula)", () => {
    expect(normalizeMathLatex("RRF\\_Score(d)")).toBe("RRF_Score(d)");
    expect(normalizeMathLatex("\\sum\\_{m \\in M}")).toBe("\\sum_{m \\in M}");
  });

  it("unescapes \\X that KaTeX does not define (would error as-is)", () => {
    for (const [src, want] of [
      ["a\\*b", "a*b"],
      ["a\\-b", "a-b"],
      ["a\\+b", "a+b"],
      ["a\\/?b", "a/?b"],
      ["a\\<b", "a<b"],
      ["a\\[b\\]c", "a[b]c"],
      ["a\\(b\\)c", "a(b)c"],
      ["a\\?b", "a?b"],
      ["a\\@b", "a@b"],
    ]) {
      expect(normalizeMathLatex(src)).toBe(want);
    }
  });

  it("keeps \\punct KaTeX defines as-is", () => {
    for (const s of [
      "a\\%b",
      "a\\$b",
      "a\\&b",
      "a\\#b",
      "a\\{b\\}c",
      "a\\^b",
      "a\\|b",
      "a\\~b",
      "a\\,b",
      "a\\;b",
      "a\\!b",
      'a\\"b',
      "a\\'b",
      "a\\`b",
      "a\\:b",
      "a\\.b",
      "a\\=b",
      "a\\>b",
    ]) {
      expect(normalizeMathLatex(s)).toBe(s);
    }
  });

  it("keeps \\\\ (line break) and does not unescape the \\\\ in \\\\_", () => {
    expect(normalizeMathLatex("a\\\\b")).toBe("a\\\\b");
    // `\\` is consumed as a line break first, so the following `_` stays.
    expect(normalizeMathLatex("a\\\\_b")).toBe("a\\\\_b");
  });

  it("leaves letter commands and plain text untouched", () => {
    expect(normalizeMathLatex("\\frac{1}{2} \\in \\mathbb{R}")).toBe(
      "\\frac{1}{2} \\in \\mathbb{R}",
    );
    expect(normalizeMathLatex("x + y = z")).toBe("x + y = z");
  });
});

describe("repairDoubledBackslashes (double-escaped LaTeX artifacts)", () => {
  it("collapses \\\\ + letter to a single-backslash command", () => {
    expect(repairDoubledBackslashes("\\\\vec{x}")).toBe("\\vec{x}");
    expect(repairDoubledBackslashes("\\\\mathbf{10\\\\text{ RPS}}")).toBe(
      "\\mathbf{10\\text{ RPS}}",
    );
    expect(repairDoubledBackslashes("\\\\approx \\\\epsilon")).toBe("\\approx \\epsilon");
  });

  it("leaves real line breaks alone (\\\\ before space / newline / & / [)", () => {
    expect(repairDoubledBackslashes("a \\\\ b")).toBe("a \\\\ b");
    // aligned-row end: `\\` then newline then the next row
    expect(repairDoubledBackslashes("a \\\\ b \\\\\nc &= d")).toBe("a \\\\ b \\\\\nc &= d");
    expect(repairDoubledBackslashes("x &= y \\\\ z")).toBe("x &= y \\\\ z");
    expect(repairDoubledBackslashes("\\\\[2pt]x")).toBe("\\\\[2pt]x");
  });

  it("reads a line break directly followed by a letter as a command (accepted risk)", () => {
    expect(repairDoubledBackslashes("y\\\\z")).toBe("y\\z");
  });

  it("does not touch \\\\ before non-letters (spacers) or plain text", () => {
    expect(repairDoubledBackslashes("a \\\\, b")).toBe("a \\\\, b");
    expect(repairDoubledBackslashes("x + y = z")).toBe("x + y = z");
  });

  it("is idempotent on clean LaTeX and repairs one level of multi-escape", () => {
    expect(repairDoubledBackslashes("\\vec{x}")).toBe("\\vec{x}");
    expect(repairDoubledBackslashes(repairDoubledBackslashes("\\\\vec{x}"))).toBe("\\vec{x}");
    // `\\\\vec` (two escape levels) → one level repaired, one remains
    expect(repairDoubledBackslashes("\\\\\\\\vec")).toBe("\\\\\\vec");
  });
});

describe("paste-time math repair (transformPasted)", () => {
  it("re-writes double-escaped latex in a pasted inline math node", () => {
    const e = makeEditor("x");
    const math = e.schema.nodes.mathInline.create({ latex: "\\\\mathbf{10\\\\text{ RPS}}" });
    const para = e.schema.nodes.paragraph.create(null, [math]);
    const slice = new Slice(Fragment.from(para), 0, 0);

    const out = transformedPaste(slice, e.view);
    expect(out).not.toBe(slice);

    const paraOut = out.content.firstChild;
    expect(paraOut).not.toBeNull();
    const mathOut = paraOut!.firstChild;
    expect(mathOut?.type.name).toBe("mathInline");
    expect(mathOut?.attrs.latex).toBe("\\mathbf{10\\text{ RPS}}");
    e.destroy();
  });

  it("returns the same slice when nothing needs repair", () => {
    const e = makeEditor("x");
    const math = e.schema.nodes.mathInline.create({ latex: "\\vec{x}" });
    const para = e.schema.nodes.paragraph.create(null, [math]);
    const slice = new Slice(Fragment.from(para), 0, 0);

    expect(transformedPaste(slice, e.view)).toBe(slice);
    e.destroy();
  });

  it("repairs display math too", () => {
    const e = makeEditor("x");
    const math = e.schema.nodes.mathDisplay.create({ latex: "\\\\vec{a} \\\\times \\\\vec{b}" });
    const slice = new Slice(Fragment.from(math), 0, 0);

    const out = transformedPaste(slice, e.view);
    expect(out.content.firstChild?.attrs.latex).toBe("\\vec{a} \\times \\vec{b}");
    e.destroy();
  });

  it("full paste chain: raw clipboard text with double-escaped math lands clean", () => {
    const e = makeEditor("x");
    // tiptap-markdown's clipboardTextParser path: Markdown → HTML → slice.
    const storage = e.storage as unknown as {
      markdown?: { parser?: { parse?: (c: string, o?: { inline?: boolean }) => string } };
    };
    const parser = storage.markdown?.parser;
    if (!parser || !parser.parse) throw new Error("markdown parser not available on this editor");
    const html = parser.parse("Rate: $\\\\mathbf{10\\\\text{ RPS}}$ per user", { inline: true });
    const dom = document.createElement("div");
    dom.innerHTML = html;
    const slice = DOMParser.fromSchema(e.schema).parseSlice(dom, { preserveWhitespace: true });

    let before: string | null = null;
    slice.content.descendants((n) => {
      if (n.type.name === "mathInline") before = n.attrs.latex as string;
    });
    expect(before).toBe("\\\\mathbf{10\\\\text{ RPS}}"); // double-escaped, as pasted

    const out = transformedPaste(slice, e.view);
    let after: string | null = null;
    out.content.descendants((n) => {
      if (n.type.name === "mathInline") after = n.attrs.latex as string;
    });
    expect(after).toBe("\\mathbf{10\\text{ RPS}}"); // repaired to standard LaTeX
    e.destroy();
  });

  it("repaired paste renders as KaTeX without errors in the editor DOM", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("x", el);
    const math = e.schema.nodes.mathInline.create({ latex: "\\\\vec{x}" });
    const para = e.schema.nodes.paragraph.create(null, [math]);
    const slice = new Slice(Fragment.from(para), 0, 0);

    const out = transformedPaste(slice, e.view);
    const tr = e.state.tr.replaceSelection(out);
    e.view.updateState(e.state.apply(tr));

    const dom = el.querySelector(".math-inline-katex");
    expect(dom).not.toBeNull();
    expect(dom!.innerHTML).toContain("katex");
    expect(dom!.innerHTML).not.toContain("katex-error");
    e.destroy();
    el.remove();
  });
});

describe("findMathSpans", () => {
  it("finds inline spans and skips currency / spaced dollars", () => {
    expect(findMathSpans("a $b$ c")).toEqual([{ start: 2, end: 5, latex: "b", display: false }]);
    expect(findMathSpans("$5 and $10")).toEqual([]);
    expect(findMathSpans("$ a $")).toEqual([]);
    expect(findMathSpans("no math here")).toEqual([]);
  });

  it("finds display spans and several inline spans in one text node", () => {
    expect(findMathSpans("$$x^2$$")).toEqual([{ start: 0, end: 7, latex: "x^2", display: true }]);
    const spans = findMathSpans("$a$ mid $b$");
    expect(spans.map((s) => s.latex)).toEqual(["a", "b"]);
  });
});

describe("HTML paste math injection (transformPastedHTML)", () => {
  it("turns $...$ in web-pasted HTML into inline math markup with repaired latex", () => {
    const e = makeEditor("x");
    const out = injectedMathHtml('<div>Rate: $\\\\mathbf{10\\\\text{ RPS}}$ per user</div>', e.view);
    expect(out).toContain('data-type="math-inline"');
    expect(out).toContain('data-latex="\\mathbf{10\\text{ RPS}}"');
    expect(out).toContain("Rate: ");
    e.destroy();
  });

  it("turns $$...$$ into display math markup", () => {
    const e = makeEditor("x");
    const out = injectedMathHtml('<div>$$\\\\vec{a} \\\\times \\\\vec{b}$$</div>', e.view);
    expect(out).toContain('data-type="math-display"');
    expect(out).toContain('data-latex="\\vec{a} \\times \\vec{b}"');
    e.destroy();
  });

  it("leaves $...$ inside <code>/<pre> untouched", () => {
    const e = makeEditor("x");
    const src = "<div>use <code>$a$</code> and <pre>$b$</pre> literally</div>";
    expect(injectedMathHtml(src, e.view)).toBe(src);
    e.destroy();
  });

  it("returns the original string when there is no math at all", () => {
    const e = makeEditor("x");
    const src = "<p>hello <b>world</b></p>";
    expect(injectedMathHtml(src, e.view)).toBe(src);
    e.destroy();
  });

  it("preserves non-math formatting in the output", () => {
    const e = makeEditor("x");
    const out = injectedMathHtml("<p><b>bold</b> and $x$</p>", e.view);
    expect(out).toContain("<b>bold</b>");
    expect(out).toContain('data-type="math-inline"');
    e.destroy();
  });

  it("injected markup parses into math nodes through the ProseMirror schema", () => {
    const e = makeEditor("x");
    const html = injectedMathHtml('<div>Rate: $\\\\vec{x}$ end</div>', e.view);
    const dom = document.createElement("div");
    dom.innerHTML = html;
    const slice = DOMParser.fromSchema(e.schema).parseSlice(dom, { preserveWhitespace: true });
    let name: string | null = null;
    let latex: string | null = null;
    // NOTE: returning false from a descendants() callback stops descent,
    // so the callback must not return false to reach nested math nodes.
    slice.content.descendants((n) => {
      if (n.type.name === "mathInline") {
        name = n.type.name;
        latex = n.attrs.latex as string;
      }
    });
    expect(name).toBe("mathInline");
    expect(latex).toBe("\\vec{x}");
    e.destroy();
  });

  it("end to end: web-pasted HTML lands as rendered KaTeX in the editor", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("x", el);
    const html = injectedMathHtml('<div>Rate: $\\\\vec{x}$ end</div>', e.view);
    const dom = document.createElement("div");
    dom.innerHTML = html;
    const slice = DOMParser.fromSchema(e.schema).parseSlice(dom, { preserveWhitespace: true });
    const tr = e.state.tr.replaceSelection(slice);
    e.view.updateState(e.state.apply(tr));
    const rendered = el.querySelector(".math-inline-katex");
    expect(rendered).not.toBeNull();
    expect(rendered!.innerHTML).toContain("katex");
    expect(rendered!.innerHTML).not.toContain("katex-error");
    e.destroy();
    el.remove();
  });
});

describe("renderMath", () => {
  it("renders inline KaTeX HTML", () => {
    const out = renderMath("E=mc^2", false);
    expect(out).toContain('class="katex"');
    expect(out).not.toContain("katex-display");
  });

  it("renders display KaTeX HTML", () => {
    const out = renderMath("\\frac{a}{b}", true);
    expect(out).toContain("katex-display");
  });

  it("renders parse errors in place (KaTeX error style, no throw)", () => {
    const out = renderMath("\\frac{a}", false);
    expect(out).toContain("katex-error");
  });

  it("renders escaped-underscore math with real subscripts (user formula)", () => {
    const out = renderMath(
      "RRF\\_Score(d \\in D) = \\sum\\_{m \\in M} \\frac{1}{k + r_m(d)}",
      true,
    );
    expect(out).not.toContain("katex-error");
    // \sum\_{m \in M} must become a subscripted sum, not a flat `_`.
    expect(out).toContain("msupsub");
    // No literal underscore text node may remain (the broken rendering).
    expect(out).not.toContain(">_</span>");
  });

  it("renders escaped-underscore inline math with real subscripts", () => {
    const out = renderMath("RRF\\_Score(d)", false);
    expect(out).not.toContain("katex-error");
    expect(out).toContain("msupsub");
  });
});

describe("image node mapping in the editor DOM", () => {
  it("renders the mapped src in <img>", () => {
    setImageBaseDir("/docs/dir");
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("![alt](assets/pic.png)", el);
    const img = el.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/docs/dir/assets/pic.png");
    e.destroy();
    el.remove();
  });

  it("keeps remote srcs untouched", () => {
    setImageBaseDir("/docs/dir");
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("![alt](https://example.com/x.png)", el);
    const img = el.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://example.com/x.png");
    e.destroy();
    el.remove();
  });
});

describe("math node views in the editor DOM", () => {
  it("renders inline KaTeX", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("Text $E=mc^2$ end", el);
    expect(el.querySelector(".math-inline-katex .katex")).not.toBeNull();
    e.destroy();
    el.remove();
  });

  it("renders display KaTeX", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("A\n\n$$\n\\int x\\,dx\n$$\n\nB", el);
    expect(el.querySelector(".math-display-katex .katex-display")).not.toBeNull();
    e.destroy();
    el.remove();
  });

  it("re-renders when the latex attribute changes", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("Text $a+b$ end", el);
    let pos = -1;
    e.state.doc.descendants((n, p) => {
      if (n.type.name === "mathInline") pos = p;
      return true;
    });
    expect(pos).toBeGreaterThan(0);
    const before = el.querySelector(".math-inline-katex")?.innerHTML ?? "";
    e.view.dispatch(e.state.tr.setNodeMarkup(pos, null, { latex: "x^2+y^2" }));
    const after = el.querySelector(".math-inline-katex")?.innerHTML ?? "";
    expect(after).not.toBe(before);
    e.destroy();
    el.remove();
  });
});

describe("footnote command", () => {
  it("inserts a ref and a definition with an auto id", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("A claim.", el);
    e.chain().focus().insertFootnote().run();
    const md = getMarkdown(e);
    expect(md).toContain("[^1]");
    expect(md).toContain("[^1]: Footnote text");
    e.destroy();
    el.remove();
  });

  it("auto-increments ids across inserts", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("First.[^9]\n\n[^9]: Existing.", el);
    // Place the cursor at the end of the first paragraph's text
    // ("First." = 6 chars, paragraph starts at 1).
    e.commands.setTextSelection(7);
    e.chain().focus().insertFootnote().run();
    const md = getMarkdown(e);
    expect(md).toContain("[^9]: Existing.");
    expect(md).toContain("[^10]");
    expect(md).toContain("[^10]: Footnote text");
    e.destroy();
    el.remove();
  });
});

// ---------------------------------------------------------------------------
// P6 review regressions
// ---------------------------------------------------------------------------

describe("resolveImageSrc traversal guard", () => {
  it("rejects relative paths that escape the document dir", () => {
    expect(resolveImageSrc("../outside.png", "/docs")).toBe(null);
    expect(resolveImageSrc("../../../etc/passwd", "/docs")).toBe(null);
    expect(resolveImageSrc("assets/../../outside.png", "/docs")).toBe(null);
    expect(resolveImageSrc("..\\..\\evil.png", "/docs")).toBe(null);
  });

  it("resolves legitimate paths inside the document dir", () => {
    expect(resolveImageSrc("assets/x.png", "/docs")).toBe("/docs/assets/x.png");
    expect(resolveImageSrc("sub/x.png", "/docs")).toBe("/docs/sub/x.png");
    // A `..` that cancels out (stays inside) is fine.
    expect(resolveImageSrc("a/../x.png", "/docs")).toBe("/docs/x.png");
  });

  it("decodes the URL-encoded src back to a filesystem path", () => {
    // Space (encoded by markdown-it / encodeRelPath) decodes to the real name.
    expect(resolveImageSrc("my%20file.png", "/docs")).toBe("/docs/my file.png");
    // A literal `%20` in the filename is stored double-encoded and decodes
    // to the literal `%20` — never to a space.
    expect(resolveImageSrc("100%2520report.png", "/docs")).toBe("/docs/100%20report.png");
    // A lone `%` (malformed) is not a valid sequence — fall back to the raw
    // string instead of throwing.
    expect(resolveImageSrc("100%.png", "/docs")).toBe("/docs/100%.png");
    // Literal parens (encodeURI leaves them) pass through the decode.
    expect(resolveImageSrc("a(b).png", "/docs")).toBe("/docs/a(b).png");
    // Unicode decodes to the real name.
    expect(resolveImageSrc("%D1%84%D0%B0%D0%B9%D0%BB.png", "/docs")).toBe("/docs/файл.png");
  });
});

describe("encodeRelPath", () => {
  it("percent-encodes unsafe chars, keeps / and ascii", () => {
    expect(encodeRelPath("my file.png")).toBe("my%20file.png");
    expect(encodeRelPath("a/b c.png")).toBe("a/b%20c.png");
    expect(encodeRelPath("assets/uuid.png")).toBe("assets/uuid.png");
    expect(encodeRelPath("файл.png")).toBe("%D1%84%D0%B0%D0%B9%D0%BB.png");
    // A literal `%` is encoded to `%25` so decode is the exact inverse.
    expect(encodeRelPath("100%20report.png")).toBe("100%2520report.png");
    // Backslashes are normalized to forward slashes first.
    expect(encodeRelPath("a\\b c.png")).toBe("a/b%20c.png");
  });

  it("round-trips through decodeURIComponent", () => {
    for (const name of ["my file.png", "a(b).png", "100%20report.png", "файл.png", "x"]) {
      expect(decodeURIComponent(encodeRelPath(name))).toBe(name);
    }
  });
});

describe("math parse (P1-1)", () => {
  it("parses single-line $$...$$ as a mathDisplay node", () => {
    const e = makeEditor("Before\n\n$$x^2$$\n\nAfter");
    let found = false;
    e.state.doc.descendants((n) => {
      if (n.type.name === "mathDisplay" && n.attrs.latex === "x^2") found = true;
      return true;
    });
    expect(found).toBe(true);
    e.destroy();
  });
});

describe("link protocol guard (P1-2)", () => {
  it("rejects javascript: URLs when parsing links", () => {
    const e = makeEditor("[x](javascript:alert(1))");
    const hrefs: string[] = [];
    e.state.doc.descendants((n) => {
      n.marks.forEach((m) => {
        if (m.type.name === "link") hrefs.push(String(m.attrs.href));
      });
      return true;
    });
    expect(hrefs).toHaveLength(0);
    e.destroy();
  });

  it("accepts http(s) links", () => {
    const e = makeEditor("[ok](https://example.com)");
    const hrefs: string[] = [];
    e.state.doc.descendants((n) => {
      n.marks.forEach((m) => {
        if (m.type.name === "link") hrefs.push(String(m.attrs.href));
      });
      return true;
    });
    expect(hrefs).toEqual(["https://example.com"]);
    e.destroy();
  });
});

describe("image cell serialization (P1-4)", () => {
  it("keeps an image-only table cell", () => {
    const e = makeEditor("| h |\n|---|\n| ![](assets/x.png) |");
    const md = getMarkdown(e);
    expect(md).toContain("![](assets/x.png)");
    e.destroy();
  });

  it("escapes a pipe in the image alt so the cell stays intact (P2-new-1)", () => {
    const e = makeEditor("| h |\n|---|\n| ![a\\|b](x.png) |");
    const md = getMarkdown(e);
    // The `|` in the alt must be escaped, otherwise it splits the cell.
    expect(md).toContain("![a\\|b](x.png)");
    // And the table structure is preserved (two rows incl. delimiter).
    expect(md.split("\n").filter((l) => l.startsWith("|")).length).toBe(3);
    e.destroy();
  });
});

describe("imageMarkdownString (P2)", () => {
  it("escapes ] in the alt so the syntax survives", () => {
    expect(imageMarkdownString("img/pic.png", "a]b", null)).toBe("![a\\]b](img/pic.png)");
  });

  it("uses the angle-bracket form for a src with literal parens", () => {
    expect(imageMarkdownString("a(b).png", "alt", null)).toBe("![alt](<a(b).png>)");
  });

  it("emits a URL-encoded src in the plain form (normal case)", () => {
    expect(imageMarkdownString("my%20file.png", "alt", null)).toBe("![alt](my%20file.png)");
  });

  it("still brackets a literal space defensively", () => {
    expect(imageMarkdownString("my file.png", "alt", null)).toBe("![alt](<my file.png>)");
  });

  it("omits the title when absent and escapes it when present", () => {
    expect(imageMarkdownString("x.png", "a", null)).toBe("![a](x.png)");
    expect(imageMarkdownString("x.png", "a", 't"t')).toBe('![a](x.png "t\\"t")');
  });
});
