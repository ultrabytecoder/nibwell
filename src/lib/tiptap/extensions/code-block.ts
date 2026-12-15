/**
 * Code block with a top-right chrome: language picker + copy button.
 *
 * Extends CodeBlockLowlight (its lowlight decoration plugin keeps working —
 * inline token decorations are applied inside contentDOM) and adds a
 * NodeView whose chrome lives OUTSIDE the contentDOM (the `<code>` element,
 * which ProseMirror owns and keeps syncing, including while typing).
 *
 * Chrome event/mutation isolation (see mermaid.ts for the codebase
 * NodeView pattern): `stopEvent` keeps header clicks/changes away from
 * ProseMirror (so the native <select> dropdown and the copy button behave
 * natively); `ignoreMutation` whitelists mutations inside the header
 * (e.g. the "Copied" text swap) without blanket-ignoring contentDOM.
 */

import type { AnyExtension, NodeViewRendererProps } from "@tiptap/core";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { lowlight } from "lowlight";
import type { Node as PmNode } from "@tiptap/pm/model";
import type { ViewMutationRecord } from "@tiptap/pm/view";

import { CODE_LANGUAGES, normalizeLanguage } from "../utils/code-languages";

function codeBlockNodeView() {
  return ({ node, editor, getPos }: NodeViewRendererProps) => {
    let currentNode: PmNode = node;

    // --- DOM (chrome outside, contentDOM inside) -------------------------
    const dom = document.createElement("div");
    dom.className = "code-block-wrapper";

    const header = document.createElement("div");
    header.className = "code-block-header";
    header.contentEditable = "false";

    const select = document.createElement("select");
    select.className = "code-lang-select";
    select.setAttribute("aria-label", "Code language");

    const autoOption = document.createElement("option");
    autoOption.value = "";
    autoOption.textContent = "Auto";
    select.appendChild(autoOption);
    for (const lang of CODE_LANGUAGES) {
      const option = document.createElement("option");
      option.value = lang.value;
      option.textContent = lang.label;
      select.appendChild(option);
    }

    const copyBtn = document.createElement("button");
    copyBtn.className = "code-copy-btn";
    copyBtn.type = "button";
    copyBtn.textContent = "Copy";

    header.appendChild(select);
    header.appendChild(copyBtn);

    const pre = document.createElement("pre");
    const code = document.createElement("code");
    pre.appendChild(code);
    dom.appendChild(header);
    dom.appendChild(pre);

    // --- chrome sync -------------------------------------------------------
    function selectHasOption(value: string): boolean {
      return [...select.options].some((o) => o.value === value);
    }

    function syncChrome(n: PmNode): void {
      const norm = normalizeLanguage(n.attrs.language);
      // A custom (unregistered) fence language gets its own option so it is
      // never silently erased from the picker.
      if (norm !== "" && !selectHasOption(norm)) {
        const option = document.createElement("option");
        option.value = norm;
        option.textContent = norm;
        select.appendChild(option);
      }
      select.value = norm;
      code.className = n.attrs.language ? `language-${n.attrs.language}` : "";
    }

    function onSelectChange(): void {
      const pos = getPos();
      if (typeof pos !== "number") return;
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(pos, undefined, {
          ...currentNode.attrs,
          language: select.value || null,
        }),
      );
      editor.commands.focus();
    }

    let copyTimer: ReturnType<typeof setTimeout> | null = null;

    async function onCopyClick(): Promise<void> {
      const text = currentNode.textContent;
      try {
        await writeText(text);
      } catch {
        // Outside Tauri IPC (browser dev, tests): web-clipboard fallback.
        await navigator.clipboard?.writeText(text).catch(() => {});
      }
      copyBtn.textContent = "Copied";
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyBtn.textContent = "Copy";
      }, 1500);
    }

    select.addEventListener("change", onSelectChange);
    copyBtn.addEventListener("click", () => void onCopyClick());

    syncChrome(currentNode);

    return {
      dom,
      contentDOM: code,
      update(n: PmNode) {
        if (n.type.name !== "codeBlock") return false;
        currentNode = n;
        syncChrome(n);
        return true;
      },
      stopEvent(e: Event) {
        return header.contains(e.target as Node);
      },
      ignoreMutation(m: ViewMutationRecord) {
        return header.contains(m.target);
      },
      destroy() {
        if (copyTimer) clearTimeout(copyTimer);
      },
    };
  };
}

const CodeBlockWithChrome = CodeBlockLowlight.configure({ lowlight }).extend({
  // Same node name ("codeBlock") so keymap, isActive/getAttributes,
  // tiptap-markdown storage and existing tests are unaffected.
  addNodeView() {
    return codeBlockNodeView();
  },
});

export function codeBlockExtensions(): AnyExtension[] {
  return [CodeBlockWithChrome];
}
