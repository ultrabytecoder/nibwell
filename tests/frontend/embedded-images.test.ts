/**
 * Embedded (data-URI) images: markdown-it must accept `data:image/*`
 * destinations (AI generators embed SVG diagrams as base64 data URIs),
 * while `javascript:` / `vbscript:` / `file:` / non-image `data:` stay
 * blocked. Also pins the viewer path (marked + DOMPurify), which already
 * renders data-URI images.
 */

import { describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";

import { createExtensions } from "$lib/tiptap/editor";
import { getMarkdown } from "$lib/tiptap/serialize";
import { renderMarkdown } from "$lib/utils/markdown";

const SVG_B64 = "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4="; // <svg xmlns="…"/>
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUg==";

function makeEditor(md: string): Editor {
  return new Editor({ extensions: createExtensions(), content: md });
}

/** All image-node `src` values in the document, in order. */
function imageSrcs(editor: Editor): string[] {
  const srcs: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "image") srcs.push(node.attrs.src as string);
  });
  return srcs;
}

describe("embedded data-URI images (editor)", () => {
  it("parses data:image/svg+xml;base64 into an image node", () => {
    const e = makeEditor(`![ASCII diagram](data:image/svg+xml;base64,${SVG_B64})`);
    expect(imageSrcs(e)).toEqual([`data:image/svg+xml;base64,${SVG_B64}`]);
    e.destroy();
  });

  it("round-trips the URI byte-identically and idempotently", () => {
    const md = `![ASCII diagram](data:image/svg+xml;base64,${SVG_B64})`;
    const e1 = makeEditor(md);
    expect(imageSrcs(e1)).toHaveLength(1);
    const md1 = getMarkdown(e1);
    expect(md1).toContain(`![ASCII diagram](data:image/svg+xml;base64,${SVG_B64})`);
    const e2 = makeEditor(md1);
    const md2 = getMarkdown(e2);
    expect(md2.trim()).toBe(md1.trim());
    e1.destroy();
    e2.destroy();
  });

  it("parses the plain (percent-encoded) SVG form", () => {
    const e = makeEditor("![x](data:image/svg+xml,%3Csvg/%3E)");
    expect(imageSrcs(e)).toEqual(["data:image/svg+xml,%3Csvg/%3E"]);
    e.destroy();
  });

  it("accepts a mixed-case scheme", () => {
    const e = makeEditor(`![x](DATA:IMAGE/SVG+XML;base64,${SVG_B64})`);
    expect(imageSrcs(e)).toHaveLength(1);
    e.destroy();
  });

  it("keeps data:image/png working (default-allow regression)", () => {
    const e = makeEditor(`![p](data:image/png;base64,${PNG_B64})`);
    expect(imageSrcs(e)).toEqual([`data:image/png;base64,${PNG_B64}`]);
    e.destroy();
  });

  it("blocks non-image data: in images (stays literal text)", () => {
    const e = makeEditor("![x](data:text/html,<b>hi</b>)");
    expect(imageSrcs(e)).toEqual([]);
    expect(getMarkdown(e)).toContain("data:text/html");
    e.destroy();
  });

  it("blocks javascript: in links (default preserved)", () => {
    const e = makeEditor("[t](javascript:alert(1))");
    expect(e.getHTML()).not.toContain("<a");
    expect(getMarkdown(e)).toContain("javascript:alert(1)");
    e.destroy();
  });
});

describe("embedded data-URI images (viewer)", () => {
  it("renderMarkdown keeps data:image/svg+xml through DOMPurify", () => {
    const html = renderMarkdown(`![alt](data:image/svg+xml;base64,${SVG_B64})`);
    expect(html).toMatch(/<img[^>]*src="data:image\/svg\+xml;base64,/);
  });
});
