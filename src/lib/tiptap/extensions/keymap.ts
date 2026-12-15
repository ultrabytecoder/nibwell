/**
 * Editor keyboard shortcuts that the stock TipTap extensions do not ship:
 * spec heading levels (Ctrl/Cmd+Shift+1..6), task-item toggle (Ctrl/Cmd+
 * Shift+X), link prompt (Ctrl/Cmd+K), plus the spec blockquote / code
 * block keys layered on top of the built-ins (Ctrl/Cmd+Shift+Q / +C;
 * the built-in Ctrl/Cmd+Shift+B / Ctrl/Cmd+Alt+C keep working too).
 */

import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";

function applyLink(editor: Editor, url: string): void {
  const chain = editor.chain().focus().extendMarkRange("link");
  // Prompting the default value on an active link means "remove the link".
  if (editor.isActive("link") && url === "https://") {
    chain.unsetLink().run();
  } else {
    chain.setLink({ href: url }).run();
  }
}

export const keymapExtension = Extension.create({
  name: "nibwellKeymap",

  addKeyboardShortcuts() {
    const toggleTaskItem = () => {
      const $from = this.editor.state.selection.$from;
      let inTaskItem = false;
      for (let d = 0; d < $from.depth; d++) {
        if ($from.node(d + 1).type.name === "taskItem") {
          inTaskItem = true;
          break;
        }
      }
      // No stock toggle command: lift out of the item, or wrap the current
      // paragraph in a task list (PM's wrapIn adds the list + item nodes).
      if (inTaskItem) return this.editor.commands.liftListItem("taskItem");
      return this.editor.commands.wrapIn("taskList");
    };

    const setLink = () => {
      const url = window.prompt("Link URL", "https://");
      if (url === null) return false; // canceled — let the event pass through
      applyLink(this.editor, url);
      return true;
    };

    return {
      "Mod-Shift-1": () => this.editor.commands.toggleHeading({ level: 1 }),
      "Mod-Shift-2": () => this.editor.commands.toggleHeading({ level: 2 }),
      "Mod-Shift-3": () => this.editor.commands.toggleHeading({ level: 3 }),
      "Mod-Shift-4": () => this.editor.commands.toggleHeading({ level: 4 }),
      "Mod-Shift-5": () => this.editor.commands.toggleHeading({ level: 5 }),
      "Mod-Shift-6": () => this.editor.commands.toggleHeading({ level: 6 }),
      "Mod-Shift-x": toggleTaskItem,
      "Mod-k": setLink,
      "Mod-Shift-q": () => this.editor.commands.toggleBlockquote(),
      "Mod-Shift-c": () => this.editor.commands.toggleCodeBlock(),
    };
  },
});
