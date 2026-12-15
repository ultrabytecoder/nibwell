/**
 * Markdown → sanitized HTML for the read-only viewer.
 * Uses `marked` (GFM) + `DOMPurify`. Kept pure so it is unit-testable.
 */

import { marked } from "marked";
import DOMPurify from "dompurify";
import { lowlight } from "lowlight";
import type { RootContent } from "hast";

import { encodeMermaidSource } from "./mermaid";
import { escapeAttr, escapeHtml } from "../tiptap/utils/escape";
import { pluginRegistry } from "../plugins/registry.svelte";

marked.setOptions({
  gfm: true,
  breaks: false,
});

/**
 * ` ```mermaid ` fences become placeholder divs; `ReadOnlyViewer` fills
 * them with the rendered SVG after DOM insertion (kept out of this pure
 * function so it stays unit-testable without a live DOM).
 *
 * The source is base64-encoded: DOMPurify strips attributes containing
 * `-->` (mermaid's basic arrow) under SAFE_FOR_XML — see
 * `encodeMermaidSource`.
 *
 * Fences with a recognized language are syntax-highlighted with lowlight
 * (the same highlighter instance as the editor's CodeBlockLowlight); the
 * token spans carry the hljs-v11 class names styled by `src/code-theme.css`
 * under the `.markdown` scope. Unlabeled and unknown-language fences
 * delegate to a stock renderer instance — marked's
 * `false`-means-default fallback is runtime-only, not typed.
 */
const defaultRenderer = new marked.Renderer();

/**
 * Serialize a lowlight HAST tree to an HTML string. lowlight output is
 * flat: `span` elements (properties.className) and text nodes — no other
 * element kinds, no attributes beyond class, so this small serializer is
 * the whole dependency surface (no hast-util-to-html needed).
 */
function hastToHtml(nodes: RootContent[]): string {
  return nodes
    .map((node) => {
      if (node.type === "text") return escapeHtml(node.value);
      if (node.type !== "element") return "";
      // lowlight always emits string[]; the hast type is wider — normalize.
      const raw = node.properties?.className;
      const classes = (Array.isArray(raw) ? raw : [raw])
        .filter((c): c is string => typeof c === "string")
        .join(" ");
      const classAttr = classes ? ` class="${classes}"` : "";
      return `<${node.tagName}${classAttr}>${hastToHtml(node.children)}</${node.tagName}>`;
    })
    .join("");
}

marked.use({
  renderer: {
    code(token) {
      const l = (token.lang ?? "").trim().split(/\s+/)[0];
      if (l === "mermaid") {
        return `<div class="mermaid-viewer" data-source="${encodeMermaidSource(token.text)}"></div>\n`;
      }
      if (l && pluginRegistry.getFenceBlock(l)) {
        return `<div class="plugin-fence-viewer" data-plugin-lang="${escapeAttr(l.toLowerCase())}" data-source="${encodeMermaidSource(token.text)}"></div>\n`;
      }
      if (l) {
        try {
          const tree = lowlight.highlight(l, token.text);
          return `<pre><code class="language-${escapeHtml(l)}">${hastToHtml(tree.children)}\n</code></pre>\n`;
        } catch {
          // Unknown language: fall through to the plain renderer.
        }
      }
      return defaultRenderer.code(token);
    },
  },
});

/**
 * DOMPurify's default export is bound to the global `window` in browsers and
 * under jsdom (vitest). In a non-DOM context it is a factory — guard for that.
 */
function sanitize(html: string): string {
  const d = typeof window === "undefined" ? DOMPurify(window) : DOMPurify;
  return d.sanitize(html, { ADD_ATTR: ["target"] }) as string;
}

/** Render a Markdown string to a sanitized HTML string. */
export function renderMarkdown(md: string): string {
  const html = marked.parse(md, { async: false }) as string;
  return sanitize(html);
}
