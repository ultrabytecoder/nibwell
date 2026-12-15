/**
 * Tests for the edit-window module: single-window lifecycle, clean-refresh
 * vs. dirty-refuse, and the save path (re-validation + dispatch + ack).
 * The Tauri APIs are mocked; the module itself runs for real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorView } from "@tiptap/pm/view";
import type { MermaidEditContext } from "$lib/utils/mermaid-edit-window";

const {
  invokeMock,
  emitToMock,
  listenMock,
  getByLabelMock,
  destroyMock,
  showMock,
  unminimizeMock,
  setFocusMock,
  createdCount,
  lastWindow,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(async () => ({})),
  emitToMock: vi.fn(async () => {}),
  listenMock: vi.fn(),
  getByLabelMock: vi.fn(),
  destroyMock: vi.fn(async () => {}),
  showMock: vi.fn(async () => {}),
  unminimizeMock: vi.fn(async () => {}),
  setFocusMock: vi.fn(async () => {}),
  createdCount: { count: 0 },
  lastWindow: {
    current: null as null | {
      once: (event: string, cb: (e: unknown) => void) => void;
      destroy: () => Promise<void>;
      show: () => Promise<void>;
      unminimize: () => Promise<void>;
      setFocus: () => Promise<void>;
    },
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: emitToMock,
  listen: listenMock,
}));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: class MockWebviewWindow {
    constructor(_label: string, _options?: Record<string, unknown>) {
      createdCount.count++;
      lastWindow.current = this as unknown as typeof lastWindow.current;
      this.destroy = destroyMock;
      this.show = showMock;
      this.unminimize = unminimizeMock;
      this.setFocus = setFocusMock;
    }
    once(_event: string, _cb: (e: unknown) => void): void {}
    destroy = destroyMock;
    show = showMock;
    unminimize = unminimizeMock;
    setFocus = setFocusMock;
    static getByLabel(label: string) {
      return getByLabelMock(label);
    }
  },
}));

// The preview-window module is mocked so the save path doesn't touch Tauri.
const { syncMock } = vi.hoisted(() => ({ syncMock: vi.fn(async () => {}) }));
vi.mock("$lib/utils/mermaid-window", () => ({
  syncMermaidWindowIfOpen: syncMock,
}));

// Re-imported per test (resetModules) so the module-level singleton state
// (listenersRegistered, current) starts clean. The hoisted mock deps are
// shared and persist across resets.
interface EditWindowModule {
  openMermaidEditWindow: (source: string, ctx: Omit<MermaidEditContext, "dirty">) => Promise<void>;
  setActiveDocPathProvider: (fn: (() => string | null) | null) => void;
}

let MT: EditWindowModule;
const {
  MERMAID_EDIT_WINDOW_LABEL,
  MERMAID_EDIT_SAVED_EVENT,
  MERMAID_EDIT_DIRTY_EVENT,
  MERMAID_EDIT_RELOAD_EVENT,
  MERMAID_EDIT_NOTICE_EVENT,
  MERMAID_EDIT_EXITED_EVENT,
  MERMAID_EDIT_ACK_EVENT,
} = {
  MERMAID_EDIT_WINDOW_LABEL: "mermaid-edit",
  MERMAID_EDIT_SAVED_EVENT: "mermaid-edit-saved",
  MERMAID_EDIT_DIRTY_EVENT: "mermaid-edit-dirty",
  MERMAID_EDIT_RELOAD_EVENT: "mermaid-edit-reload",
  MERMAID_EDIT_NOTICE_EVENT: "mermaid-edit-notice",
  MERMAID_EDIT_EXITED_EVENT: "mermaid-edit-exited",
  MERMAID_EDIT_ACK_EVENT: "mermaid-edit-save-ack",
};

describe("mermaid-edit-window", () => {
  // Capture the listeners the module registered (saved / dirty / exited).
  const listeners = new Map<string, (e: { payload: unknown }) => void>();

  interface FakeTr {
    setNodeMarkup: ReturnType<typeof vi.fn>;
  }

  type FakeDoc = {
    descendants: (fn: (node: unknown, pos: number) => boolean) => boolean;
  };

  interface FakeView {
    state: {
      doc: FakeDoc;
      tr: FakeTr;
    };
    dispatch: ReturnType<typeof vi.fn>;
  }

  function fakeViewWithNodes(nodes: Array<{ pos: number; source: string }>): FakeView {
    const doc: FakeDoc = {
      descendants: (fn: (node: unknown, pos: number) => boolean) => {
        for (const n of nodes) {
          const handled = fn(
            { type: { name: "mermaidDiagram" }, attrs: { source: n.source } },
            n.pos,
          );
          if (handled === false) return false;
        }
        return true;
      },
    };
    return {
      state: {
        doc,
        tr: { setNodeMarkup: vi.fn(() => ({ committed: true })) },
      },
      dispatch: vi.fn(),
    };
  }

  beforeEach(async () => {
    vi.resetModules();
    invokeMock.mockClear();
    emitToMock.mockClear();
    listenMock.mockClear();
    getByLabelMock.mockReset().mockResolvedValue(null);
    destroyMock.mockClear();
    showMock.mockClear();
    unminimizeMock.mockClear();
    setFocusMock.mockClear();
    syncMock.mockClear();
    createdCount.count = 0;
    listeners.clear();
    // listen() mock: register the callback by event name.
    listenMock.mockImplementation(async (event: string, cb: (e: { payload: unknown }) => void) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    });
    MT = await import("$lib/utils/mermaid-edit-window");
    MT.setActiveDocPathProvider(() => "/active/doc.md");
  });

  it("ignores an empty source", async () => {
    await MT.openMermaidEditWindow("   ", {
      view: null as never,
      oldSource: "",
      docPath: null,
      nodePos: null,
    });
    expect(createdCount.count).toBe(0);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("creates the window and writes the payload on first open", async () => {
    const view = fakeViewWithNodes([{ pos: 0, source: "graph TD\n    A --> B" }]);
    await MT.openMermaidEditWindow("graph TD\n    A --> B", {
      view: view as unknown as EditorView,
      oldSource: "graph TD\n    A --> B",
      docPath: "/active/doc.md",
      nodePos: null,
    });
    expect(invokeMock).toHaveBeenCalledWith("set_mermaid_edit", {
      source: "graph TD\n    A --> B",
    });
    expect(createdCount.count).toBe(1);
    expect(lastWindow.current).not.toBeNull();
  });

  it("refreshes the payload and focuses an existing clean window", async () => {
    const view = fakeViewWithNodes([{ pos: 0, source: "graph TD\n    A --> B" }]);
    // Register an existing window.
    const existing = {
      once: vi.fn(),
      unminimize: unminimizeMock,
      show: showMock,
      setFocus: setFocusMock,
      destroy: destroyMock,
    };
    getByLabelMock.mockResolvedValue(existing);

    // Open once to register listeners, then re-open with the window present.
    await MT.openMermaidEditWindow("graph TD\n    A --> B", {
      view: view as unknown as EditorView,
      oldSource: "graph TD\n    A --> B",
      docPath: "/active/doc.md",
      nodePos: null,
    });
    expect(createdCount.count).toBe(0); // no new window — existing branch

    // Second open with a clean session — refresh + reload + focus.
    getByLabelMock.mockResolvedValue(existing);
    invokeMock.mockClear();
    await MT.openMermaidEditWindow("graph TD\n    A --> C", {
      view: view as unknown as EditorView,
      oldSource: "graph TD\n    A --> C",
      docPath: "/active/doc.md",
      nodePos: null,
    });
    expect(invokeMock).toHaveBeenCalledWith("set_mermaid_edit", {
      source: "graph TD\n    A --> C",
    });
    expect(emitToMock).toHaveBeenCalledWith(MERMAID_EDIT_WINDOW_LABEL, MERMAID_EDIT_RELOAD_EVENT, {
      source: "graph TD\n    A --> C",
    });
    expect(setFocusMock).toHaveBeenCalled();
  });

  it("refuses to overwrite a dirty session and shows a banner", async () => {
    const view = fakeViewWithNodes([{ pos: 0, source: "graph TD\n    A --> B" }]);
    const existing = {
      once: vi.fn(),
      unminimize: unminimizeMock,
      show: showMock,
      setFocus: setFocusMock,
      destroy: destroyMock,
    };
    getByLabelMock.mockResolvedValue(existing);

    await MT.openMermaidEditWindow("graph TD\n    A --> B", {
      view: view as unknown as EditorView,
      oldSource: "graph TD\n    A --> B",
      docPath: "/active/doc.md",
      nodePos: null,
    });

    // Simulate the user typing — the child emits the dirty event.
    const dirtyListener = listeners.get(MERMAID_EDIT_DIRTY_EVENT);
    expect(dirtyListener).toBeTruthy();
    dirtyListener!({ payload: { dirty: true } } as { payload: unknown });

    emitToMock.mockClear();
    await MT.openMermaidEditWindow("graph TD\n    A --> C", {
      view: view as unknown as EditorView,
      oldSource: "graph TD\n    A --> C",
      docPath: "/active/doc.md",
      nodePos: null,
    });

    // The reload event must NOT fire, and the notice must be emitted.
    expect(emitToMock).not.toHaveBeenCalledWith(
      MERMAID_EDIT_WINDOW_LABEL,
      MERMAID_EDIT_RELOAD_EVENT,
      expect.anything(),
    );
    expect(emitToMock).toHaveBeenCalledWith(
      MERMAID_EDIT_WINDOW_LABEL,
      MERMAID_EDIT_NOTICE_EVENT,
      expect.objectContaining({ message: expect.stringContaining("Finish editing") }),
    );
  });

  it("applies the save to a single matching node and acks ok", async () => {
    const nodes = [{ pos: 0, source: "graph TD\n    A --> B" }];
    const view = fakeViewWithNodes(nodes);
    const setNodeMarkup = vi.fn(() => ({ committed: true }));
    const dispatch = vi.fn();
    const spiedView: FakeView = {
      state: { doc: view.state.doc, tr: { setNodeMarkup } },
      dispatch: vi.fn((tr: unknown) => {
        dispatch(tr);
      }),
    };

    await MT.openMermaidEditWindow("graph TD\n    A --> B", {
      view: spiedView as unknown as EditorView,
      oldSource: "graph TD\n    A --> B",
      docPath: "/active/doc.md",
      nodePos: null,
    });

    const savedListener = listeners.get(MERMAID_EDIT_SAVED_EVENT);
    expect(savedListener).toBeTruthy();

    const ackSpy = emitToMock;
    await savedListener!({ payload: { source: "graph TD\n    A --> C" } } as { payload: unknown });

    // setNodeMarkup called with the merged attrs.
    expect(setNodeMarkup).toHaveBeenCalledWith(
      0,
      null,
      expect.objectContaining({ source: "graph TD\n    A --> C\n" }),
    );
    expect(syncMock).toHaveBeenCalledWith("graph TD\n    A --> C\n");
    expect(ackSpy).toHaveBeenCalledWith(MERMAID_EDIT_WINDOW_LABEL, MERMAID_EDIT_ACK_EVENT, {
      ok: true,
    });
  });

  it("rejects when the target no longer matches", async () => {
    const nodes = [{ pos: 0, source: "DIFFERENT SOURCE" }];
    const view = fakeViewWithNodes(nodes);
    const dispatch = vi.fn();
    const spiedView: FakeView = {
      state: { doc: view.state.doc, tr: { setNodeMarkup: vi.fn(() => ({ x: 1 })) } },
      dispatch,
    } as FakeView;

    await MT.openMermaidEditWindow("graph TD\n    A --> B", {
      view: spiedView as unknown as EditorView,
      oldSource: "graph TD\n    A --> B",
      docPath: "/active/doc.md",
      nodePos: null,
    });

    const savedListener = listeners.get(MERMAID_EDIT_SAVED_EVENT)!;
    await savedListener({ payload: { source: "graph TD\n    A --> C" } } as { payload: unknown });

    expect(dispatch).not.toHaveBeenCalled();
    expect(emitToMock).toHaveBeenCalledWith(
      MERMAID_EDIT_WINDOW_LABEL,
      MERMAID_EDIT_ACK_EVENT,
      expect.objectContaining({ ok: false, reason: "stale-target" }),
    );
  });

  it("applies the save to the original node when identical siblings exist", async () => {
    const same = "graph TD\n    A --> B";
    const nodes = [
      { pos: 0, source: same },
      { pos: 5, source: same },
    ];
    const view = fakeViewWithNodes(nodes);
    const setNodeMarkup = vi.fn(() => ({ committed: true }));
    const dispatch = vi.fn();
    const spiedView: FakeView = {
      state: { doc: view.state.doc, tr: { setNodeMarkup } },
      dispatch,
    } as FakeView;

    await MT.openMermaidEditWindow(same, {
      view: spiedView as unknown as EditorView,
      oldSource: same,
      docPath: "/active/doc.md",
      nodePos: 5,
    });

    const savedListener = listeners.get(MERMAID_EDIT_SAVED_EVENT)!;
    await savedListener({ payload: { source: "graph TD\n    A --> C" } } as { payload: unknown });

    // The edit lands on the node that was opened, never the identical sibling.
    expect(setNodeMarkup).toHaveBeenCalledWith(
      5,
      null,
      expect.objectContaining({ source: "graph TD\n    A --> C\n" }),
    );
    expect(dispatch).toHaveBeenCalled();
  });

  it("rejects on ambiguity", async () => {
    const same = "graph TD\n    A --> B";
    const nodes = [
      { pos: 0, source: same },
      { pos: 5, source: same },
    ];
    const view = fakeViewWithNodes(nodes);
    const dispatch = vi.fn();
    const spiedView: FakeView = {
      state: { doc: view.state.doc, tr: { setNodeMarkup: vi.fn(() => ({ x: 1 })) } },
      dispatch,
    } as FakeView;

    await MT.openMermaidEditWindow(same, {
      view: spiedView as unknown as EditorView,
      oldSource: same,
      docPath: "/active/doc.md",
      nodePos: null,
    });

    const savedListener = listeners.get(MERMAID_EDIT_SAVED_EVENT)!;
    await savedListener({ payload: { source: "graph TD\n    A --> C" } } as { payload: unknown });

    expect(dispatch).not.toHaveBeenCalled();
    expect(emitToMock).toHaveBeenCalledWith(
      MERMAID_EDIT_WINDOW_LABEL,
      MERMAID_EDIT_ACK_EVENT,
      expect.objectContaining({ ok: false, reason: "ambiguous-target" }),
    );
  });

  it("rejects when the active document path changed", async () => {
    const nodes = [{ pos: 0, source: "graph TD\n    A --> B" }];
    const view = fakeViewWithNodes(nodes);
    const dispatch = vi.fn();
    const spiedView: FakeView = {
      state: { doc: view.state.doc, tr: { setNodeMarkup: vi.fn(() => ({ x: 1 })) } },
      dispatch,
    } as FakeView;

    await MT.openMermaidEditWindow("graph TD\n    A --> B", {
      view: spiedView as unknown as EditorView,
      oldSource: "graph TD\n    A --> B",
      docPath: "/some/path/doc.md",
      nodePos: null,
    });

    // The provider now returns a different path.
    MT.setActiveDocPathProvider(() => "/other/doc.md");

    const savedListener = listeners.get(MERMAID_EDIT_SAVED_EVENT)!;
    await savedListener({ payload: { source: "graph TD\n    A --> C" } } as { payload: unknown });

    expect(dispatch).not.toHaveBeenCalled();
    expect(emitToMock).toHaveBeenCalledWith(
      MERMAID_EDIT_WINDOW_LABEL,
      MERMAID_EDIT_ACK_EVENT,
      expect.objectContaining({ ok: false, reason: "document-changed" }),
    );
  });

  it("clears the context when the child reports exited", async () => {
    await MT.openMermaidEditWindow("graph TD\n    A --> B", {
      view: null as never,
      oldSource: "graph TD\n    A --> B",
      docPath: "/active/doc.md",
      nodePos: null,
    });
    const exitedListener = listeners.get(MERMAID_EDIT_EXITED_EVENT);
    expect(exitedListener).toBeTruthy();
    exitedListener!({ payload: { saved: false } });
    // The dirty state no longer applies — re-open creates a fresh session.
    getByLabelMock.mockResolvedValue(null);
    invokeMock.mockClear();
    await MT.openMermaidEditWindow("graph TD\n    A --> C", {
      view: null as never,
      oldSource: "graph TD\n    A --> C",
      docPath: "/active/doc.md",
      nodePos: null,
    });
    expect(invokeMock).toHaveBeenCalledWith("set_mermaid_edit", {
      source: "graph TD\n    A --> C",
    });
    expect(createdCount.count).toBeGreaterThanOrEqual(1);
  });
});
