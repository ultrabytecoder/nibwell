/**
 * Dynamic TipTap atom node factory for plugin-registered fenced code blocks.
 * Mirrors `src/lib/tiptap/extensions/mermaid.ts`: overrides markdown-it's fence
 * renderer for the target language, keeps raw Markdown round-trip byte-stable,
 * and delegates rendering into a live NodeView with theme reactivity.
 */

import { Node } from "@tiptap/core";
import type MarkdownIt from "markdown-it";
import type { Node as PmNode } from "@tiptap/pm/model";
import { escapeAttr, escapeHtml } from "$lib/tiptap/utils/escape";
import { getEffectiveTheme, subscribeToTheme } from "$lib/utils/mermaid";
import type { PluginFenceBlockDef } from "./types";

interface MarkdownSerializerState {
  write(text?: string): void;
  ensureNewLine(): void;
  closeBlock(node: PmNode): void;
}

function normalizeSource(s: string): string {
  return s === "" ? "" : s.replace(/\n+$/, "\n");
}

function fenceDelimiter(source: string): string {
  let maxRun = 2;
  const re = /`{3,}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return "`".repeat(maxRun + 1);
}

/**
 * Create a TipTap Node extension for a plugin-contributed fenced code block.
 */
export function createPluginFenceExtension(
  pluginId: string,
  language: string,
  render: PluginFenceBlockDef["render"],
): Node {
  const safeName = `pluginFence_${pluginId.replace(/[^a-zA-Z0-9]/g, "_")}_${language.replace(/[^a-zA-Z0-9]/g, "_")}`;
  const dataType = `plugin-fence-${language}`;
  const registeredMds = new WeakSet<object>();

  return Node.create({
    name: safeName,
    group: "block",
    atom: true,
    selectable: true,
    draggable: false,

    addAttributes() {
      return {
        source: {
          default: "",
          parseHTML: (el: HTMLElement) => normalizeSource(el.getAttribute("data-source") ?? ""),
          renderHTML: (attrs: Record<string, unknown>) => ({
            "data-source": String(attrs.source ?? ""),
          }),
        },
      };
    },

    parseHTML() {
      return [{ tag: `div[data-type="${dataType}"]` }];
    },

    renderHTML({ HTMLAttributes }) {
      return ["div", { ...HTMLAttributes, "data-type": dataType }];
    },

    addStorage() {
      return {
        markdown: {
          serialize(state: MarkdownSerializerState, node: PmNode) {
            const raw = normalizeSource(String(node.attrs.source ?? ""));
            const fence = fenceDelimiter(raw);
            state.write(`${fence}${language}\n`);
            if (raw) state.write(raw);
            state.ensureNewLine();
            state.write(fence);
            state.closeBlock(node);
          },
          parse: {
            setup(md: MarkdownIt) {
              if (registeredMds.has(md)) return;
              registeredMds.add(md);
              const originalFence = md.renderer.rules.fence;
              md.renderer.rules.fence = (tokens, i, options, env, self) => {
                const token = tokens[i];
                const lang = (token.info || "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
                if (lang === language) {
                  return `<div data-type="${dataType}" data-source="${escapeAttr(token.content)}"></div>\n`;
                }
                return originalFence ? originalFence(tokens, i, options, env, self) : "";
              };
            },
          },
        },
      };
    },

    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement("div");
        dom.className = "plugin-fence-block";
        dom.dataset.pluginId = pluginId;
        dom.dataset.language = language;
        dom.contentEditable = "false";

        let currentSource = String(node.attrs.source ?? "");
        let cleanup: (() => void) | null = null;
        let runId = 0;

        const draw = () => {
          const id = ++runId;
          if (cleanup) {
            try {
              cleanup();
            } catch {
              /* ignore */
            }
            cleanup = null;
          }
          dom.innerHTML = "";
          const theme = getEffectiveTheme();
          void Promise.resolve()
            .then(() => render(currentSource, dom, { theme }))
            .then((maybeCleanup) => {
              if (id !== runId) {
                if (typeof maybeCleanup === "function") maybeCleanup();
                return;
              }
              if (typeof maybeCleanup === "function") cleanup = maybeCleanup;
            })
            .catch((err) => {
              if (id !== runId) return;
              dom.innerHTML = `<div class="plugin-fence-error"><strong>Plugin "${escapeHtml(pluginId)}" (${escapeHtml(language)}) error</strong><pre>${escapeHtml(String(err))}</pre></div>`;
            });
        };

        draw();
        const unsubTheme = subscribeToTheme(draw);

        return {
          dom,
          update(updatedNode) {
            if (updatedNode.type.name !== safeName) return false;
            const next = String(updatedNode.attrs.source ?? "");
            if (next !== currentSource) {
              currentSource = next;
              draw();
            }
            return true;
          },
          destroy() {
            runId++;
            unsubTheme();
            if (cleanup) {
              try {
                cleanup();
              } catch {
                /* ignore */
              }
              cleanup = null;
            }
          },
        };
      };
    },
  });
}
