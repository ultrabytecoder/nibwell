import { describe, it, expect, vi } from "vitest";
import plugin, { buildStartText } from "../../plugins/send-to-gaimode/main.js";
import type {
  PluginCommandDef,
  PluginContext,
  PluginDocumentInfo,
  PluginEditorMenuItemDef,
  PluginSelectionInfo,
  PluginToolbarButtonDef,
} from "$lib/plugins/types";

function makeMockCtx(opts: {
  doc: PluginDocumentInfo | null;
  selection?: PluginSelectionInfo | null;
  promptResult: string | null;
  settings?: Record<string, unknown>;
  netImpl?: PluginContext["net"]["request"];
}) {
  const buttons: PluginToolbarButtonDef[] = [];
  const commands: PluginCommandDef[] = [];
  const editorMenuItems: PluginEditorMenuItemDef[] = [];
  const toasts = { info: vi.fn(), success: vi.fn(), error: vi.fn() };
  const prompt = vi.fn().mockResolvedValue(opts.promptResult);
  const request = vi.fn(
    opts.netImpl ??
      (async () => ({
        status: 200,
        ok: true,
        headers: {},
        body: JSON.stringify({ ok: true, chatId: "c1", chunkCount: 1 }),
      })),
  );
  const settingsMap: Record<string, unknown> = {
    endpoint: "http://127.0.0.1:47832",
    defaultPrompt: "Look at this file: ",
    defaultSelectionPrompt: "Look at this selection: ",
    autoSend: false,
    includeFilename: true,
    ...opts.settings,
  };

  const ctx = {
    id: "send-to-gaimode",
    manifest: { id: "send-to-gaimode", name: "Send to Gaimode", version: "0.1.0", main: "main.js" },
    appVersion: "0.1.0",
    commands: {
      register: (def: PluginCommandDef) => {
        commands.push(def);
        return { dispose: () => {} };
      },
    },
    toolbar: {
      registerButton: (def: PluginToolbarButtonDef) => {
        buttons.push(def);
        return { dispose: () => {} };
      },
    },
    menus: {
      registerFileTreeItem: () => ({ dispose: () => {} }),
      registerEditorItem: (def: PluginEditorMenuItemDef) => {
        editorMenuItems.push(def);
        return { dispose: () => {} };
      },
    },
    editor: {
      getActiveDocument: () => opts.doc,
      getSelection: () => opts.selection ?? null,
      insertText: () => {},
      replaceSelection: () => {},
      setContent: () => {},
      getTipTap: () => null,
      registerExtension: () => ({ dispose: () => {} }),
      registerFenceBlock: () => ({ dispose: () => {} }),
    },
    hooks: {
      onFileOpen: () => ({ dispose: () => {} }),
      onBeforeSave: () => ({ dispose: () => {} }),
      onFileSave: () => ({ dispose: () => {} }),
      onContentChange: () => ({ dispose: () => {} }),
    },
    ui: { toast: toasts, prompt, confirm: vi.fn() },
    settings: {
      get: <T = unknown>(k: string) => settingsMap[k] as T,
      getAll: () => ({ ...settingsMap }),
      set: vi.fn(),
      onChange: () => ({ dispose: () => {} }),
    },
    storage: { read: vi.fn(), write: vi.fn() },
    net: { request },
    onCleanup: () => {},
  } as unknown as PluginContext;

  return { ctx, buttons, commands, editorMenuItems, toasts, prompt, request };
}

describe("send-to-gaimode plugin", () => {
  it("formats short files with prompt first and repeats prompt at the end for large chunked files", () => {
    const short = buildStartText("# Doc\n\nBody", "notes.md", "Look at this file: summarize", true);
    expect(short).toBe("Look at this file: summarize\n\nFile: notes.md\n\n# Doc\n\nBody");

    const largeBody = "paragraph line\n".repeat(700);
    const large = buildStartText(largeBody, "big.md", "Look at this file: review", true);
    expect(large.startsWith("Look at this file: review\n\nFile: big.md")).toBe(true);
    expect(large.endsWith("\n\n---\n\nLook at this file: review")).toBe(true);
  });

  it("registers toolbar button + command, pre-fills default prompt, and posts large markdown with chunk count toast", async () => {
    const { ctx, buttons, commands, toasts, prompt, request } = makeMockCtx({
      doc: {
        path: "/docs/spec.md",
        name: "spec.md",
        kind: "markdown",
        content: "# Spec\n\n" + "line\n".repeat(2000),
        dirty: false,
      },
      promptResult: "Look at this file: Find any gaps",
      settings: { autoSend: true },
      netImpl: async () => ({
        status: 200,
        ok: true,
        headers: {},
        body: JSON.stringify({ ok: true, chatId: "chat-42", chunkCount: 3 }),
      }),
    });

    plugin.activate(ctx);
    expect(buttons).toHaveLength(1);
    expect(commands).toHaveLength(2);
    expect(buttons[0].isDisabled?.()).toBe(false);

    await buttons[0].onClick();

    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultValue: "Look at this file: ",
      }),
    );

    expect(request).toHaveBeenCalledTimes(1);
    const req = request.mock.calls[0]?.[0];
    expect(req).toBeDefined();
    if (!req) return;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("http://127.0.0.1:47832/api/new-conversation");
    const body = JSON.parse(req.body!);
    expect(body.title).toBe("spec.md");
    expect(body.autoSend).toBe(true);
    expect(body.text).toContain("File: spec.md");
    expect(body.text.startsWith("Look at this file: Find any gaps")).toBe(true);
    expect(body.text.endsWith("Look at this file: Find any gaps")).toBe(true);
    expect(toasts.success).toHaveBeenCalledWith("Sent to Gaimode (3 chunks)");
  });

  it("aborts silently when user cancels the prompt", async () => {
    const { ctx, buttons, request, toasts } = makeMockCtx({
      doc: {
        path: "/docs/a.md",
        name: "a.md",
        kind: "markdown",
        content: "# Hello",
        dirty: false,
      },
      promptResult: null,
    });

    plugin.activate(ctx);
    await buttons[0].onClick();
    expect(request).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("shows a helpful error toast when gaimode-ui is unreachable", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, buttons, toasts } = makeMockCtx({
      doc: {
        path: "/docs/a.md",
        name: "a.md",
        kind: "markdown",
        content: "# Hello",
        dirty: false,
      },
      promptResult: "Explain",
      netImpl: async () => {
        throw new Error("connection refused");
      },
    });

    plugin.activate(ctx);
    await buttons[0].onClick();
    expect(toasts.error).toHaveBeenCalledWith(
      "Could not reach Gaimode — make sure gaimode-ui is running.",
    );
    errSpy.mockRestore();
  });

  it("registers an editor context menu item that sends only the selected text", async () => {
    const doc: PluginDocumentInfo = {
      path: "/docs/guide.md",
      name: "guide.md",
      kind: "markdown",
      content: "# Full Guide\n\nParagraph 1\n\nParagraph 2",
      dirty: false,
    };
    const selection: PluginSelectionInfo = { from: 14, to: 25, text: "Paragraph 1" };
    const { ctx, editorMenuItems, prompt, request, toasts } = makeMockCtx({
      doc,
      selection,
      promptResult: "Look at this selection: rewrite more clearly",
    });

    plugin.activate(ctx);
    expect(editorMenuItems).toHaveLength(1);
    const item = editorMenuItems[0];

    expect(item.when?.({ document: doc, selection: { from: 0, to: 0, text: "" } })).toBe(false);
    expect(item.when?.({ document: doc, selection })).toBe(true);

    await item.onClick({ document: doc, selection });

    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultValue: "Look at this selection: ",
      }),
    );
    expect(request).toHaveBeenCalledTimes(1);
    const req = request.mock.calls[0]?.[0];
    expect(req).toBeDefined();
    if (!req) return;
    const body = JSON.parse(req.body!);
    expect(body.title).toBe("guide.md (selection)");
    expect(body.text).toBe(
      "Look at this selection: rewrite more clearly\n\nFile: guide.md (selection)\n\nParagraph 1",
    );
    expect(toasts.success).toHaveBeenCalledWith("Sent to Gaimode");
  });
});
