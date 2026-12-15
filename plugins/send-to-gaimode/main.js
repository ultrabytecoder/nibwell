/**
 * Nibwell plugin: Send to Gaimode
 *
 * - Adds an editor toolbar button and Command Palette command to prompt and
 *   send the active Markdown file to gaimode-ui (`POST /api/new-conversation`).
 * - Adds an editor right-click context menu item (and Command Palette command)
 *   to prompt and send the current editor selection to gaimode-ui.
 *
 * Large payloads (>7,500 chars) repeat the user's prompt at the end so
 * gaimode-ui's built-in chunker (~6k–7.5k chars/chunk) sends context parts
 * sequentially and places the prompt on the final part.
 */

/**
 * Compose the conversation start text for gaimode-ui.
 * @param {string} content
 * @param {string} filename
 * @param {string} userPrompt
 * @param {boolean} includeFilename
 * @returns {string}
 */
export function buildStartText(content, filename, userPrompt, includeFilename) {
  const header = includeFilename && filename ? `File: ${filename}\n\n` : "";
  const docBody = `${header}${content.trimEnd()}`;
  const trimmedPrompt = userPrompt.trim();
  if (!trimmedPrompt) return docBody;
  const combined = `${trimmedPrompt}\n\n${docBody}`;
  // For large files that gaimode-ui will split into multiple chunks (>7500 chars),
  // repeat the user's prompt at the end so the final chunk carries the instruction directly.
  if (combined.length > 7500) {
    return `${combined}\n\n---\n\n${trimmedPrompt}`;
  }
  return combined;
}

export default {
  /** @param {import("../../src/lib/plugins/types").PluginContext} ctx */
  activate(ctx) {
    const isMarkdownActive = () => {
      const doc = ctx.editor.getActiveDocument();
      return Boolean(doc && doc.kind === "markdown");
    };

    /**
     * @param {string} startText
     * @param {string} title
     */
    const postToGaimode = async (startText, title) => {
      const endpoint = String(ctx.settings.get("endpoint") || "http://127.0.0.1:47832").replace(
        /\/+$/,
        "",
      );
      const autoSend = Boolean(ctx.settings.get("autoSend"));

      if (!startText.trim()) {
        ctx.ui.toast.info("Nothing to send — content and prompt are empty.");
        return;
      }

      try {
        const res = await ctx.net.request({
          method: "POST",
          url: `${endpoint}/api/new-conversation`,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: startText,
            title,
            autoSend,
          }),
          timeoutMs: 10000,
        });

        if (!res.ok) {
          ctx.ui.toast.error(`Gaimode returned HTTP ${res.status}`);
          return;
        }

        let chunkCount = 1;
        try {
          const parsed = JSON.parse(res.body);
          if (typeof parsed.chunkCount === "number") chunkCount = parsed.chunkCount;
        } catch {
          // ignore non-JSON body
        }

        if (chunkCount > 1) {
          ctx.ui.toast.success(`Sent to Gaimode (${chunkCount} chunks)`);
        } else {
          ctx.ui.toast.success("Sent to Gaimode");
        }
      } catch (err) {
        console.error("[send-to-gaimode] request failed:", err);
        ctx.ui.toast.error("Could not reach Gaimode — make sure gaimode-ui is running.");
      }
    };

    const sendActiveMarkdown = async () => {
      const doc = ctx.editor.getActiveDocument();
      if (!doc || doc.kind !== "markdown") {
        ctx.ui.toast.info("Open a Markdown (.md) file first.");
        return;
      }

      const defaultPrompt = String(ctx.settings.get("defaultPrompt") ?? "Look at this file: ");
      const prompt = await ctx.ui.prompt({
        title: "Send to Gaimode",
        message: `Enter your prompt to send with "${doc.name}":`,
        placeholder: "e.g. Look at this file: summarize the key points…",
        defaultValue: defaultPrompt,
        multiline: true,
        confirmLabel: "Send",
        cancelLabel: "Cancel",
      });
      if (prompt === null) return;

      const includeFilename = ctx.settings.get("includeFilename") !== false;
      const startText = buildStartText(doc.content, doc.name, prompt, includeFilename);
      await postToGaimode(startText, doc.name);
    };

    /**
     * @param {import("../../src/lib/plugins/types").PluginEditorContextMenuContext | null} snapshot
     */
    const sendSelection = async (snapshot) => {
      const doc = snapshot?.document ?? ctx.editor.getActiveDocument();
      const sel = snapshot?.selection ?? ctx.editor.getSelection();
      const selectedText = sel?.text?.trim() ?? "";
      if (!selectedText) {
        ctx.ui.toast.info("Select some text in the editor first.");
        return;
      }

      const defaultSelPrompt = String(
        ctx.settings.get("defaultSelectionPrompt") ?? "Look at this selection: ",
      );
      const label = doc?.name ? `"${doc.name}"` : "the editor";
      const prompt = await ctx.ui.prompt({
        title: "Send Selection to Gaimode",
        message: `Enter your prompt to send with the selected text from ${label}:`,
        placeholder: "e.g. Look at this selection: explain this section…",
        defaultValue: defaultSelPrompt,
        multiline: true,
        confirmLabel: "Send",
        cancelLabel: "Cancel",
      });
      if (prompt === null) return;

      const includeFilename = ctx.settings.get("includeFilename") !== false;
      const sourceLabel = doc?.name ? `${doc.name} (selection)` : "";
      const startText = buildStartText(selectedText, sourceLabel, prompt, includeFilename);
      await postToGaimode(startText, sourceLabel || "Selection");
    };

    ctx.toolbar.registerButton({
      id: "send-to-gaimode",
      label: "Gaimode",
      icon: "✦",
      title: "Send current Markdown file to Gaimode",
      isDisabled: () => !isMarkdownActive(),
      onClick: sendActiveMarkdown,
    });

    ctx.commands.register({
      id: "send-to-gaimode",
      label: "Send to Gaimode…",
      category: "Plugins",
      when: isMarkdownActive,
      run: sendActiveMarkdown,
    });

    ctx.commands.register({
      id: "send-selection-to-gaimode",
      label: "Send Selection to Gaimode…",
      category: "Plugins",
      when: () => Boolean(ctx.editor.getSelection()?.text?.trim()),
      run: () => sendSelection(null),
    });

    ctx.menus.registerEditorItem({
      id: "send-selection-to-gaimode",
      label: "✦ Send selection to Gaimode…",
      when: ({ selection }) => Boolean(selection && selection.text.trim().length > 0),
      onClick: (menuCtx) => sendSelection(menuCtx),
    });
  },
};
