import { describe, expect, it } from "vitest";
import { renderMarkdown } from "$lib/utils/markdown";

describe("renderMarkdown", () => {
  it("renders headings and paragraphs", () => {
    const html = renderMarkdown("# Title\n\nHello **world**");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>world</strong>");
  });

  it("renders GFM tables and task lists", () => {
    const md = "| a | b |\n|---|---|\n| 1 | 2 |\n\n- [ ] todo\n- [x] done";
    const html = renderMarkdown(md);
    expect(html).toContain("<table>");
    expect(html).toContain("<th>a</th>");
    expect(html).toContain('type="checkbox"');
  });

  it("renders fenced code blocks", () => {
    const html = renderMarkdown("```\ncode();\n```");
    expect(html).toContain("<pre><code>");
    expect(html).toContain("code();");
  });

  it("sanitizes raw HTML scripts", () => {
    const html = renderMarkdown('<script>alert("x")</script>\n\nhi');
    expect(html).not.toContain("<script>");
    expect(html).toContain("hi");
  });

  it("sanitizes javascript: URLs", () => {
    const html = renderMarkdown("[click](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
  });

  it("handles empty input", () => {
    expect(renderMarkdown("")).toBe("");
  });

  it("syntax-highlights fenced code with a known language", () => {
    const html = renderMarkdown("```js\nconst x = 1; // hi\n```");
    expect(html).toContain('<code class="language-js">');
    expect(html).toContain('<span class="hljs-keyword">const</span>');
    expect(html).toContain('<span class="hljs-number">1</span>');
    expect(html).toContain('<span class="hljs-comment">// hi</span>');
  });

  it("syntax-highlights via language alias (py -> python)", () => {
    const html = renderMarkdown("```py\ndef f():\n    return 1\n```");
    expect(html).toContain('<code class="language-py">');
    expect(html).toContain("hljs-keyword");
    expect(html).toContain("hljs-title");
  });

  it("keeps HTML characters in highlighted code escaped", () => {
    const html = renderMarkdown('```js\nconst s = "<script>alert(1)</script>";\n```');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("falls back to plain code for unknown languages", () => {
    const html = renderMarkdown("```unknownlang\nfoo < bar\n```");
    expect(html).toContain('class="language-unknownlang"');
    expect(html).toContain("foo &lt; bar");
    expect(html).not.toContain("hljs-");
  });
});
