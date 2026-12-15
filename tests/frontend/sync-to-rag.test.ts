import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../../plugins/sync-to-rag/main.js";
import type {
  PluginCommandDef,
  PluginContext,
  PluginDocumentInfo,
  PluginFileSaveHook,
  PluginHttpRequest,
  PluginHttpResponse,
} from "$lib/plugins/types";

function makeMockCtx(opts: {
  doc?: PluginDocumentInfo | null;
  settings?: Record<string, unknown>;
  netImpl?: PluginContext["net"]["request"];
} = {}) {
  const commands = new Map<string, PluginCommandDef>();
  const saveHooks: PluginFileSaveHook[] = [];
  const cleanupFns: Array<() => void> = [];
  const toasts = { info: vi.fn(), success: vi.fn(), error: vi.fn() };
  const request = vi.fn(
    opts.netImpl ??
      (async (): Promise<PluginHttpResponse> => ({
        status: 200,
        ok: true,
        headers: {},
        body: JSON.stringify({ status: "indexed", chunks: 3 }),
      })),
  );

  const settingsMap: Record<string, unknown> = {
    endpoint: "http://127.0.0.1:8000",
    autoSyncOnSave: true,
    debounceMs: 2000,
    notifyOnAutoSync: false,
    ...opts.settings,
  };

  const ctx = {
    id: "sync-to-rag",
    manifest: { id: "sync-to-rag", name: "Sync to Nibwell RAG", version: "0.1.0", main: "main.js" },
    appVersion: "0.1.0",
    commands: {
      register: (def: PluginCommandDef) => {
        commands.set(def.id, def);
        return { dispose: () => commands.delete(def.id) };
      },
    },
    toolbar: {
      registerButton: () => ({ dispose: () => {} }),
    },
    menus: {
      registerFileTreeItem: () => ({ dispose: () => {} }),
      registerEditorItem: () => ({ dispose: () => {} }),
    },
    editor: {
      getActiveDocument: () => opts.doc ?? null,
      getSelection: () => null,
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
      onFileSave: (fn: PluginFileSaveHook) => {
        saveHooks.push(fn);
        return {
          dispose: () => {
            const idx = saveHooks.indexOf(fn);
            if (idx >= 0) saveHooks.splice(idx, 1);
          },
        };
      },
      onContentChange: () => ({ dispose: () => {} }),
    },
    ui: { toast: toasts, prompt: vi.fn(), confirm: vi.fn() },
    settings: {
      get: <T = unknown>(k: string) => settingsMap[k] as T,
      getAll: () => ({ ...settingsMap }),
      set: vi.fn(),
      onChange: () => ({ dispose: () => {} }),
    },
    storage: { read: vi.fn(), write: vi.fn() },
    net: { request },
    onCleanup: (fn: () => void) => {
      cleanupFns.push(fn);
    },
  } as unknown as PluginContext;

  const emitSave = (doc: PluginDocumentInfo) => {
    for (const fn of saveHooks) void fn(doc);
  };

  const cleanup = () => {
    for (const fn of cleanupFns) fn();
  };

  return { ctx, commands, toasts, request, emitSave, cleanup, settingsMap };
}

describe("sync-to-rag plugin", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces rapid autosaves of a markdown file into a single POST /api/v1/index/file", async () => {
    const { ctx, request, toasts, emitSave } = makeMockCtx();
    plugin.activate(ctx);

    const doc: PluginDocumentInfo = {
      path: "/home/itserg/notes/plan.md",
      name: "plan.md",
      kind: "markdown",
      content: "# Plan",
      dirty: false,
    };

    emitSave(doc);
    await vi.advanceTimersByTimeAsync(1000);
    emitSave(doc);
    await vi.advanceTimersByTimeAsync(1999);
    expect(request).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(1);
    const req = request.mock.calls[0]?.[0] as PluginHttpRequest;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("http://127.0.0" + ".1:8000/api/v1/index/file");
    expect(JSON.parse(req.body ?? "{}")).toEqual({ path: "/home/itserg/notes/plan.md" });
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("ignores non-markdown files and respects autoSyncOnSave=false", async () => {
    const { ctx, request, emitSave, settingsMap } = makeMockCtx();
    plugin.activate(ctx);

    emitSave({
      path: "/home/itserg/notes/script.py",
      name: "script.py",
      kind: "text",
      content: "print(1)",
      dirty: false,
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(request).not.toHaveBeenCalled();

    settingsMap.autoSyncOnSave = false;
    emitSave({
      path: "/home/itserg/notes/plan.md",
      name: "plan.md",
      kind: "markdown",
      content: "# Plan",
      dirty: false,
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(request).not.toHaveBeenCalled();
  });

  it("fails silently on background sync when nibwell-rag is unreachable", async () => {
    const { ctx, toasts, emitSave } = makeMockCtx({
      netImpl: async () => {
        throw new Error("Connection refused");
      },
    });
    plugin.activate(ctx);

    emitSave({
      path: "/home/itserg/notes/plan.md",
      name: "plan.md",
      kind: "markdown",
      content: "# Plan",
      dirty: false,
    });
    await vi.advanceTimersByTimeAsync(2500);

    expect(toasts.error).not.toHaveBeenCalled();
    expect(toasts.info).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("retries once after 5s when background sync receives 409 Conflict", async () => {
    let attempt = 0;
    const { ctx, request, emitSave } = makeMockCtx({
      netImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          return { status: 409, ok: false, headers: {}, body: "busy" };
        }
        return { status: 200, ok: true, headers: {}, body: JSON.stringify({ chunks: 2 }) };
      },
    });
    plugin.activate(ctx);

    emitSave({
      path: "/home/itserg/notes/plan.md",
      name: "plan.md",
      kind: "markdown",
      content: "# Plan",
      dirty: false,
    });

    await vi.advanceTimersByTimeAsync(2000);
    expect(request).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("shows toasts on manual command execution and cancels pending debounce", async () => {
    const doc: PluginDocumentInfo = {
      path: "/home/itserg/notes/plan.md",
      name: "plan.md",
      kind: "markdown",
      content: "# Plan",
      dirty: false,
    };
    const { ctx, commands, request, toasts, emitSave } = makeMockCtx({ doc });
    plugin.activate(ctx);

    emitSave(doc);
    await commands.get("sync-active-file")!.run();

    expect(request).toHaveBeenCalledTimes(1);
    expect(toasts.success).toHaveBeenCalledWith("Indexed in Nibwell RAG (3 chunks)");

    await vi.advanceTimersByTimeAsync(5000);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("cancels pending timers on cleanup", async () => {
    const { ctx, request, emitSave, cleanup } = makeMockCtx();
    plugin.activate(ctx);

    emitSave({
      path: "/home/itserg/notes/plan.md",
      name: "plan.md",
      kind: "markdown",
      content: "# Plan",
      dirty: false,
    });
    cleanup();

    await vi.advanceTimersByTimeAsync(5000);
    expect(request).not.toHaveBeenCalled();
  });
});
