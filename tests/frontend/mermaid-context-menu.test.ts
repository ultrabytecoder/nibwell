/**
 * Tests for the mermaid diagram right-click context menu: the shared helper
 * (store + guards + fallback coordinates), the delegated wiring in both
 * surfaces (editor node view, read-only viewer), and the one rule that
 * matters — the menu opens only for diagrams that are actually ready.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { mount, tick, unmount } from "svelte";
import ReadOnlyViewer from "$lib/components/Editor/ReadOnlyViewer.svelte";
import { createExtensions } from "$lib/tiptap/editor";
import {
  mermaidContextMenu,
  openMermaidContextMenu,
} from "$lib/stores/mermaid-context-menu.svelte";

/** The render layer is mocked (real mermaid layout is impossible in jsdom). */
const { renderMermaidMock } = vi.hoisted(() => ({
  renderMermaidMock: vi.fn(async (_source: string, _theme: string) => "<svg>mock</svg>"),
}));
vi.mock("$lib/utils/mermaid", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/utils/mermaid")>();
  return { ...actual, renderMermaid: renderMermaidMock };
});

vi.mock("$lib/utils/mermaid-window", () => ({
  openMermaidWindow: vi.fn(async (_source: string) => {}),
  syncMermaidWindowIfOpen: vi.fn(async (_source: string) => {}),
  MERMAID_WINDOW_LABEL: "mermaid-view",
  MERMAID_UPDATED_EVENT: "mermaid-updated",
}));

vi.mock("$lib/utils/mermaid-edit-window", () => ({
  openMermaidEditWindow: vi.fn(async (_source: string, _ctx: unknown) => {}),
  getActiveDocPath: vi.fn((): string | null => "/active/doc.md"),
  setActiveDocPathProvider: vi.fn(),
  MERMAID_EDIT_WINDOW_LABEL: "mermaid-edit",
  MERMAID_EDIT_SAVED_EVENT: "mermaid-edit-saved",
  MERMAID_EDIT_ACK_EVENT: "mermaid-edit-save-ack",
  MERMAID_EDIT_EXITED_EVENT: "mermaid-edit-exited",
  MERMAID_EDIT_DIRTY_EVENT: "mermaid-edit-dirty",
  MERMAID_EDIT_RELOAD_EVENT: "mermaid-edit-reload",
  MERMAID_EDIT_NOTICE_EVENT: "mermaid-edit-notice",
}));

/** Let queued microtasks + the node view's async render settle. A real
 *  delay is required: there is no event to await for the async SVG fill. */
async function settle(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 10);
  await promise;
  await tick();
}

function makeEditor(md: string, element?: HTMLElement): Editor {
  return new Editor({ element, extensions: createExtensions(), content: md });
}

let target: HTMLElement;
let viewer: unknown;
let editor: Editor | null = null;

beforeEach(() => {
  mermaidContextMenu.close();
  renderMermaidMock.mockClear();
  renderMermaidMock.mockImplementation(async () => "<svg>mock</svg>");
  target = document.createElement("div");
  document.body.appendChild(target);
});

afterEach(() => {
  if (viewer) unmount(viewer as Parameters<typeof unmount>[0]);
  viewer = undefined;
  if (editor) {
    editor.destroy();
    editor = null;
  }
  target.remove();
  mermaidContextMenu.close();
});

describe("mermaid context menu store + helper", () => {
  it("open/close round-trips the state", () => {
    expect(mermaidContextMenu.state).toBeNull();
    mermaidContextMenu.open(10, 20, "graph TD\n    A --> B\n");
    expect(mermaidContextMenu.state).toEqual({ x: 10, y: 20, source: "graph TD\n    A --> B\n" });
    mermaidContextMenu.close();
    expect(mermaidContextMenu.state).toBeNull();
  });

  it("openMermaidContextMenu consumes the event and opens the menu at the cursor", () => {
    const event = new MouseEvent("contextmenu", {
      clientX: 50,
      clientY: 60,
      bubbles: true,
      cancelable: true,
    });
    const reference = document.createElement("div");
    const consumed = openMermaidContextMenu(event, "graph TD\n    A --> B\n", reference);
    expect(consumed).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(mermaidContextMenu.state).toEqual({ x: 50, y: 60, source: "graph TD\n    A --> B\n" });
  });

  it("returns false and leaves the event untouched for an empty source", () => {
    const event = new MouseEvent("contextmenu", {
      clientX: 50,
      clientY: 60,
      bubbles: true,
      cancelable: true,
    });
    const consumed = openMermaidContextMenu(event, "   \n  ", null);
    expect(consumed).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(mermaidContextMenu.state).toBeNull();
  });

  it("falls back to the reference geometry when the event carries no coordinates", () => {
    const reference = document.createElement("div");
    vi.spyOn(reference, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 200,
      right: 300,
      bottom: 260,
      width: 200,
      height: 60,
      x: 100,
      y: 200,
      toJSON: () => ({}),
    });
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true }); // no clientX/clientY
    const consumed = openMermaidContextMenu(event, "graph TD\n", reference);
    expect(consumed).toBe(true);
    expect(mermaidContextMenu.state?.x).toBe(104);
    expect(mermaidContextMenu.state?.y).toBe(204);
  });
});

describe("editor node view: right-click opens the menu", () => {
  it("opens the menu with the node's source and prevents the native menu", async () => {
    editor = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", target);
    await settle();
    const node = target.querySelector<HTMLElement>(".mermaid-diagram");
    expect(node).not.toBeNull();

    const event = new MouseEvent("contextmenu", {
      clientX: 40,
      clientY: 45,
      bubbles: true,
      cancelable: true,
    });
    node!.dispatchEvent(event);

    expect(mermaidContextMenu.state?.source).toBe("graph TD\n    A --> B\n");
    expect(mermaidContextMenu.state?.x).toBe(40);
    expect(event.defaultPrevented).toBe(true);
  });

  it("uses the refreshed source after the node is updated", async () => {
    editor = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", target);
    await settle();

    // External edit (e.g. a save from the edit window) refreshes the node view.
    let pos = -1;
    editor.state.doc.descendants((node, p) => {
      if (node.type.name === "mermaidDiagram" && pos === -1) pos = p;
      return true;
    });
    expect(pos).toBeGreaterThan(-1);
    editor.view.dispatch(
      editor.view.state.tr.setNodeMarkup(pos, null, { source: "graph LR\n    C --> D\n" }),
    );
    await settle();

    const node = target.querySelector<HTMLElement>(".mermaid-diagram");
    node!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

    expect(mermaidContextMenu.state?.source).toBe("graph LR\n    C --> D\n");
  });

  it("does not open the menu for an empty block", () => {
    editor = makeEditor("```mermaid\n```", target);
    const node = target.querySelector<HTMLElement>(".mermaid-diagram");
    expect(node).not.toBeNull();

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    node!.dispatchEvent(event);

    expect(mermaidContextMenu.state).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it("removes the listener when the node view is destroyed", async () => {
    editor = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", target);
    await settle();
    const node = target.querySelector<HTMLElement>(".mermaid-diagram")!;
    node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(mermaidContextMenu.state).not.toBeNull();
    mermaidContextMenu.close();

    // Destroy the editor: the node view must not survive and open the menu.
    const previousNode = node;
    editor.destroy();
    editor = null;
    previousNode.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(mermaidContextMenu.state).toBeNull();
  });
});

describe("read-only viewer: right-click opens the menu", () => {
  it("opens the menu with the decoded source for a rendered diagram", async () => {
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: "```mermaid\ngraph TD\n    A --> B\n```" },
    });
    await settle();
    const placeholder = target.querySelector<HTMLElement>(".mermaid-viewer");
    expect(placeholder?.dataset.state).toBe("ok");

    const event = new MouseEvent("contextmenu", {
      clientX: 30,
      clientY: 35,
      bubbles: true,
      cancelable: true,
    });
    placeholder!.dispatchEvent(event);

    expect(mermaidContextMenu.state?.source).toBe("graph TD\n    A --> B");
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not open the menu for an error diagram (native menu stays)", async () => {
    renderMermaidMock.mockImplementation(async () => {
      throw new Error("Syntax error");
    });
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: "```mermaid\ngraph TDDDD\n```" },
    });
    await settle();
    const placeholder = target.querySelector<HTMLElement>(".mermaid-viewer");
    expect(placeholder?.dataset.state).toBe("error");

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    placeholder!.dispatchEvent(event);

    expect(mermaidContextMenu.state).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it("does not open the menu for a pending diagram", async () => {
    // A never-resolving render keeps the placeholder pending.
    const { promise: never } = Promise.withResolvers<string>();
    renderMermaidMock.mockImplementation(() => never);
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: "```mermaid\ngraph TD\n    A --> B\n```" },
    });
    await settle();
    const placeholder = target.querySelector<HTMLElement>(".mermaid-viewer");
    expect(placeholder?.dataset.state).toBe("pending");

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    placeholder!.dispatchEvent(event);

    expect(mermaidContextMenu.state).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });
});
