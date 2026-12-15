import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Node as PmNode } from "@tiptap/pm/model";
import { Editor } from "@tiptap/core";
import { mount, tick, unmount } from "svelte";

import { createExtensions } from "$lib/tiptap/editor";
import { getMarkdown } from "$lib/tiptap/serialize";
import {
  decodeMermaidSource,
  getEffectiveTheme,
  normalizeMermaidSource,
  setAppTheme,
  stripMermaidDirectives,
} from "$lib/utils/mermaid";
import { renderMarkdown } from "$lib/utils/markdown";
import { mermaidPlugin } from "$lib/tiptap/extensions/mermaid";
import ReadOnlyViewer from "$lib/components/Editor/ReadOnlyViewer.svelte";

/**
 * The render layer is mocked: real mermaid layout is impossible in jsdom
 * (no getBBox/SVG metrics). Everything around the render — parsing,
 * serialization, the node view lifecycle, the viewer pipeline — is tested
 * against the mock.
 */
const { renderMermaidMock } = vi.hoisted(() => ({
  renderMermaidMock: vi.fn(async (_source: string, _theme: string) => "<svg>mock</svg>"),
}));
vi.mock("$lib/utils/mermaid", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/utils/mermaid")>();
  return { ...actual, renderMermaid: renderMermaidMock };
});

const {
  openMermaidWindowMock,
  syncMermaidWindowIfOpenMock,
  openMermaidEditWindowMock,
  getActiveDocPathMock,
} = vi.hoisted(() => ({
  openMermaidWindowMock: vi.fn(async (_source: string) => {}),
  syncMermaidWindowIfOpenMock: vi.fn(async (_source: string) => {}),
  openMermaidEditWindowMock: vi.fn(async (_source: string, _ctx: unknown) => {}),
  getActiveDocPathMock: vi.fn((): string | null => "/active/doc.md"),
}));
vi.mock("$lib/utils/mermaid-window", () => ({
  openMermaidWindow: openMermaidWindowMock,
  syncMermaidWindowIfOpen: syncMermaidWindowIfOpenMock,
  MERMAID_WINDOW_LABEL: "mermaid-view",
  MERMAID_UPDATED_EVENT: "mermaid-updated",
}));
vi.mock("$lib/utils/mermaid-edit-window", () => ({
  openMermaidEditWindow: openMermaidEditWindowMock,
  getActiveDocPath: getActiveDocPathMock,
  setActiveDocPathProvider: vi.fn(),
  MERMAID_EDIT_WINDOW_LABEL: "mermaid-edit",
  MERMAID_EDIT_SAVED_EVENT: "mermaid-edit-saved",
  MERMAID_EDIT_ACK_EVENT: "mermaid-edit-save-ack",
  MERMAID_EDIT_EXITED_EVENT: "mermaid-edit-exited",
  MERMAID_EDIT_DIRTY_EVENT: "mermaid-edit-dirty",
  MERMAID_EDIT_RELOAD_EVENT: "mermaid-edit-reload",
  MERMAID_EDIT_NOTICE_EVENT: "mermaid-edit-notice",
}));

function makeEditor(md: string, element?: HTMLElement): Editor {
  return new Editor({ element, extensions: createExtensions(), content: md });
}

/** Let queued microtasks + the node view's async render settle. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 10));
  await tick();
}

function mermaidSources(doc: Editor["state"]["doc"]): string[] {
  const out: string[] = [];
  doc.descendants((n) => {
    if (n.type.name === "mermaidDiagram") out.push(n.attrs.source as string);
    return true;
  });
  return out;
}

let target: HTMLDivElement;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let viewer: any;

beforeEach(() => {
  renderMermaidMock.mockClear();
  renderMermaidMock.mockImplementation(async () => "<svg>mock</svg>");
  openMermaidWindowMock.mockClear();
  syncMermaidWindowIfOpenMock.mockClear();
  openMermaidEditWindowMock.mockClear();
  target = document.createElement("div");
  document.body.appendChild(target);
});

afterEach(() => {
  if (viewer) unmount(viewer);
  viewer = undefined;
  target.remove();
});

describe("normalizeMermaidSource", () => {
  it("keeps the empty source empty", () => {
    expect(normalizeMermaidSource("")).toBe("");
  });

  it("ends non-empty sources with exactly one newline", () => {
    expect(normalizeMermaidSource("a")).toBe("a\n");
    expect(normalizeMermaidSource("a\n")).toBe("a\n");
    expect(normalizeMermaidSource("a\n\n\n")).toBe("a\n");
  });
});

describe("stripMermaidDirectives", () => {
  it("removes a flat directive", () => {
    expect(stripMermaidDirectives("%%{init: {'theme': 'dark'}}%%\ngraph TD")).toBe("\ngraph TD");
  });

  it("removes a nested-brace directive whole (a [^}]* match would not)", () => {
    const src = "%%{init: {'themeVariables': {'primaryColor': '#fff'}}}%%\ngraph TD";
    expect(stripMermaidDirectives(src)).toBe("\ngraph TD");
  });

  it("removes a directive glued to same-line content", () => {
    expect(stripMermaidDirectives("%%{init: {'a':1}}%%graph TD")).toBe("graph TD");
  });

  it("leaves plain %% comments and diagram text untouched", () => {
    const src = "%% a comment\ngraph TD\n    A --> B";
    expect(stripMermaidDirectives(src)).toBe(src);
  });
});

describe("mermaidDiagram node (parse/serialize)", () => {
  it("parses a ```mermaid fence into a mermaidDiagram node with the exact source", () => {
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```");
    expect(mermaidSources(e.state.doc)).toEqual(["graph TD\n    A --> B\n"]);
    e.destroy();
  });

  it("round-trips quotes and angle brackets through the placeholder attribute", () => {
    const e = makeEditor('```mermaid\nsequenceDiagram\n    A->>B: "hi" <ok>\n```');
    expect(mermaidSources(e.state.doc)).toEqual(['sequenceDiagram\n    A->>B: "hi" <ok>\n']);
    e.destroy();
  });

  it("does not parse non-mermaid fences as mermaidDiagram", () => {
    const e = makeEditor("```js\nconst x = 1;\n```");
    let codeBlock = 0;
    e.state.doc.descendants((n) => {
      if (n.type.name === "codeBlock") codeBlock++;
      return true;
    });
    expect(mermaidSources(e.state.doc)).toEqual([]);
    expect(codeBlock).toBe(1);
    e.destroy();
  });

  it("serializes back to the exact fence", () => {
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```");
    expect(getMarkdown(e)).toBe("```mermaid\ngraph TD\n    A --> B\n```");
    e.destroy();
  });

  it("insertMermaidDiagram inserts the default diagram", () => {
    const e = makeEditor("Hello.");
    e.chain().focus().insertMermaidDiagram().run();
    expect(mermaidSources(e.state.doc)).toEqual(["graph TD\n    A --> B\n"]);
    expect(getMarkdown(e)).toContain("```mermaid\ngraph TD\n    A --> B\n```");
    e.destroy();
  });

  it("insertMermaidDiagram normalizes a source without a trailing newline", () => {
    const e = makeEditor("Hello.");
    e.chain().focus().insertMermaidDiagram("graph LR\nX --> Y").run();
    expect(mermaidSources(e.state.doc)).toEqual(["graph LR\nX --> Y\n"]);
    // The serialized fence stays well-formed (closing fence on its own line).
    expect(getMarkdown(e)).toContain("X --> Y\n```");
    e.destroy();
  });

  it("supports multiple diagrams and keeps their order", () => {
    const e = makeEditor(
      "```mermaid\ngraph TD\n    A --> B\n```\n\n```mermaid\ngraph TD\n    C --> D\n```",
    );
    expect(mermaidSources(e.state.doc)).toEqual([
      "graph TD\n    A --> B\n",
      "graph TD\n    C --> D\n",
    ]);
    e.destroy();
  });
});

describe("mermaid node view (editor DOM)", () => {
  it("renders the SVG into the node's DOM", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    await settle();
    expect(el.querySelector(".mermaid-diagram svg")).not.toBeNull();
    expect(renderMermaidMock).toHaveBeenCalledWith("graph TD\n    A --> B\n", getEffectiveTheme());
    e.destroy();
    el.remove();
  });

  it("re-renders when the source changes", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    await settle();
    expect(renderMermaidMock).toHaveBeenCalledTimes(1);
    let pos = -1;
    e.state.doc.descendants((n, p) => {
      if (n.type.name === "mermaidDiagram") pos = p;
      return true;
    });
    e.view.dispatch(e.state.tr.setNodeMarkup(pos, null, { source: "graph LR\n    C --> D\n" }));
    await settle();
    expect(renderMermaidMock).toHaveBeenCalledTimes(2);
    expect(renderMermaidMock).toHaveBeenLastCalledWith(
      "graph LR\n    C --> D\n",
      getEffectiveTheme(),
    );
    e.destroy();
    el.remove();
  });

  it("re-renders when the app theme changes", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    await settle();
    // Mirror the settings store: set data-theme, then notify.
    document.documentElement.dataset.theme = "dark";
    setAppTheme("dark");
    await settle();
    expect(renderMermaidMock).toHaveBeenLastCalledWith("graph TD\n    A --> B\n", "dark");
    document.documentElement.dataset.theme = "light";
    setAppTheme("light");
    e.destroy();
    el.remove();
  });

  it("shows the error state when rendering fails", async () => {
    renderMermaidMock.mockImplementation(async () => {
      throw new Error("Parse error on line 1");
    });
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TDDDD\n```", el);
    await settle();
    const err = el.querySelector(".mermaid-diagram .mermaid-error");
    expect(err).not.toBeNull();
    expect(err!.textContent).toContain("Parse error on line 1");
    e.destroy();
    el.remove();
  });

  it("shows the empty state for an empty diagram", async () => {
    renderMermaidMock.mockImplementation(async () => "");
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\n```", el);
    await settle();
    expect(el.querySelector(".mermaid-diagram .mermaid-empty")).not.toBeNull();
    e.destroy();
    el.remove();
  });
});

describe("editor click path (mermaid plugin)", () => {
  function plainClick(init: MouseEventInit = {}): MouseEvent {
    return new MouseEvent("mousedown", { button: 0, bubbles: true, ...init });
  }

  type ClickHandler = (
    view: Editor["view"],
    pos: number,
    node: PmNode,
    nodePos: number,
    event: MouseEvent,
    direct: boolean,
  ) => boolean | void;

  function atomOf(view: Editor["view"]): { node: PmNode; from: number } {
    let found: { node: PmNode; from: number } | null = null;
    view.state.doc.descendants((node, from) => {
      if (node.type.name === "mermaidDiagram" && !found) found = { node, from };
      return true;
    });
    if (!found) throw new Error("expected a mermaid diagram");
    return found;
  }

  function handlerFor(
    plugin: ReturnType<typeof mermaidPlugin>,
    key: "handleClickOn" | "handleDoubleClickOn",
  ): ClickHandler {
    const handler = (plugin.props as Record<string, ClickHandler | undefined> | undefined)?.[key];
    if (!handler) throw new Error(`plugin has no ${key} handler`);
    return handler;
  }

  beforeEach(() => {
    openMermaidEditWindowMock.mockClear();
  });

  afterEach(() => {
    openMermaidEditWindowMock.mockClear();
  });

  it("opens the full-screen preview after a click on the diagram", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    const { node, from } = atomOf(e.view);
    const plugin = mermaidPlugin();
    handlerFor(plugin, "handleClickOn")(e.view, 0, node, from, plainClick(), true);
    // Debounced — it must not open synchronously (that would race the double-click).
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 300));
    expect(openMermaidWindowMock).toHaveBeenCalledWith(node.attrs.source);
    e.destroy();
    el.remove();
  });

  it("schedules nothing for a click with modifiers", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    const { node, from } = atomOf(e.view);
    const plugin = mermaidPlugin();
    const click = handlerFor(plugin, "handleClickOn");
    click(e.view, 0, node, from, plainClick({ ctrlKey: true }), true);
    click(e.view, 0, node, from, plainClick({ altKey: true }), true);
    click(e.view, 0, node, from, plainClick({ button: 1 }), true);
    await new Promise((r) => setTimeout(r, 300));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
    e.destroy();
    el.remove();
  });

  it("schedules nothing for clicks on non-mermaid nodes", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("Hello.", el);
    const paragraph = e.state.doc.firstChild;
    if (!paragraph) throw new Error("expected a paragraph");
    const plugin = mermaidPlugin();
    const clicked = handlerFor(plugin, "handleClickOn")(
      e.view,
      0,
      paragraph,
      0,
      plainClick(),
      true,
    );
    expect(clicked).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
    e.destroy();
    el.remove();
  });

  it("opens nothing for an empty diagram", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\n```", el);
    const { node, from } = atomOf(e.view);
    const plugin = mermaidPlugin();
    handlerFor(plugin, "handleClickOn")(e.view, 0, node, from, plainClick(), true);
    await new Promise((r) => setTimeout(r, 300));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
    e.destroy();
    el.remove();
  });

  it("opens the edit window on double-click and cancels the pending preview", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    const { node, from } = atomOf(e.view);
    const plugin = mermaidPlugin();
    const click = handlerFor(plugin, "handleClickOn");
    const double = handlerFor(plugin, "handleDoubleClickOn");
    // The first click schedules the preview; the double-click must cancel it.
    click(e.view, 0, node, from, plainClick(), true);
    const handled = double(e.view, 0, node, from, plainClick(), true);
    expect(handled).toBe(true);
    expect(openMermaidEditWindowMock).toHaveBeenCalledWith(
      node.attrs.source,
      expect.objectContaining({ oldSource: node.attrs.source, docPath: "/active/doc.md" }),
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
    e.destroy();
    el.remove();
  });

  it("opens the preview through the view's registered plugin", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    const { node, from } = atomOf(e.view);
    e.view.someProp("handleClickOn", (f) => f(e.view, 0, node, from, plainClick(), true));
    await new Promise((r) => setTimeout(r, 300));
    expect(openMermaidWindowMock).toHaveBeenCalledWith(node.attrs.source);
    e.destroy();
    el.remove();
  });

  it("opens the edit window through the view's registered plugin", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const e = makeEditor("```mermaid\ngraph TD\n    A --> B\n```", el);
    const { node, from } = atomOf(e.view);
    const handled = e.view.someProp("handleDoubleClickOn", (f) =>
      f(e.view, 0, node, from, plainClick(), true),
    );
    expect(handled).toBe(true);
    expect(openMermaidEditWindowMock).toHaveBeenCalledWith(
      node.attrs.source,
      expect.objectContaining({ oldSource: node.attrs.source }),
    );
    e.destroy();
    el.remove();
  });
});

describe("read-only viewer mermaid placeholder", () => {
  /** Extract the (base64) data-source of the first placeholder. */
  function placeholderSource(html: string): string {
    const m = html.match(/data-source="([^"]*)"/);
    if (!m) throw new Error("no placeholder data-source found");
    return m[1];
  }

  it("emits a placeholder div with the base64 source for ```mermaid fences", () => {
    const html = renderMarkdown("```mermaid\ngraph TD\n    A --> B\n```");
    expect(html).toContain('class="mermaid-viewer"');
    // The base64 of the (marked-stripped) fence body decodes back exactly.
    expect(decodeMermaidSource(placeholderSource(html))).toBe("graph TD\n    A --> B");
    expect(html).not.toContain("language-mermaid");
  });

  it("survives DOMPurify: the arrow-heavy source keeps its attribute", () => {
    // DOMPurify strips attributes containing `-->` (SAFE_FOR_XML); base64
    // avoids that. The rendered output must still carry the placeholder.
    const html = renderMarkdown("```mermaid\ngraph TD\n    A --> B\n```");
    expect(html).toContain('class="mermaid-viewer"');
    expect(html).toContain("data-source=");
    expect(decodeMermaidSource(placeholderSource(html))).toBe("graph TD\n    A --> B");
  });

  it("round-trips quotes and angle brackets through the encoded attribute", () => {
    const src = 'sequenceDiagram\n    A->>B: "hi" <ok>\n';
    const html = renderMarkdown("```mermaid\n" + src + "```");
    expect(decodeMermaidSource(placeholderSource(html))).toBe(src.replace(/\n$/, ""));
    // The raw (unescaped) forms must not appear in the HTML.
    expect(html).not.toContain('"hi"');
    expect(html).not.toContain("<ok>");
  });

  it("leaves non-mermaid code blocks as <pre>", () => {
    const html = renderMarkdown("```js\nconst x = 1;\n```");
    expect(html).toContain("<pre>");
    expect(html).toContain("language-js");
    expect(html).not.toContain("mermaid-viewer");
  });

  it("fills the placeholders with rendered SVGs after mount", async () => {
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: "```mermaid\ngraph TD\n    A --> B\n```" },
    });
    await settle();
    const svg = target.querySelector(".mermaid-viewer svg");
    expect(svg).not.toBeNull();
    expect(renderMermaidMock).toHaveBeenCalledTimes(1);
    unmount(viewer);
    viewer = undefined;
  });

  it("shows the error state in the viewer for invalid diagrams", async () => {
    renderMermaidMock.mockImplementation(async () => {
      throw new Error("Syntax error");
    });
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: "```mermaid\ngraph TDDDD\n```" },
    });
    await settle();
    expect(target.querySelector(".mermaid-viewer .mermaid-error")).not.toBeNull();
    unmount(viewer);
    viewer = undefined;
  });
});

describe("read-only viewer: click opens the full-size preview", () => {
  const diagram = "```mermaid\ngraph TD\n    A --> B\n```";

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it("clicking a rendered diagram opens the preview with the decoded source", async () => {
    viewer = mount(ReadOnlyViewer, { target, props: { content: diagram } });
    await settle();
    const placeholder = target.querySelector<HTMLElement>(".mermaid-viewer");
    expect(placeholder?.dataset.state).toBe("ok");
    const svg = placeholder?.querySelector("svg");
    expect(svg).not.toBeNull();
    svg!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openMermaidWindowMock).toHaveBeenCalledTimes(1);
    expect(openMermaidWindowMock).toHaveBeenCalledWith("graph TD\n    A --> B");
  });

  it("stamps ok/empty/error and only ok gets the interactive affordances", async () => {
    renderMermaidMock.mockImplementation(async (source: string) => {
      if (source.startsWith("graph TDDDD")) throw new Error("Syntax error");
      return source.trim() === "" ? "" : "<svg>mock</svg>";
    });
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: diagram + "\n\n```mermaid\ngraph TDDDD\n```\n\n```mermaid\n```" },
    });
    await settle();
    const [ok, error, empty] = target.querySelectorAll<HTMLElement>(".mermaid-viewer");
    expect(ok?.dataset.state).toBe("ok");
    expect(error?.dataset.state).toBe("error");
    expect(empty?.dataset.state).toBe("empty");
    expect(ok?.tabIndex).toBe(0);
    expect(ok?.getAttribute("role")).toBe("group");
    expect(error?.hasAttribute("tabindex")).toBe(false);
    expect(error?.hasAttribute("role")).toBe(false);
    expect(empty?.hasAttribute("tabindex")).toBe(false);
  });

  it("clicking a failed or empty diagram does not open the preview", async () => {
    renderMermaidMock.mockImplementation(async (source: string) => {
      if (source.startsWith("graph TDDDD")) throw new Error("Syntax error");
      return source.trim() === "" ? "" : "<svg>mock</svg>";
    });
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: "```mermaid\ngraph TDDDD\n```\n\n```mermaid\n```" },
    });
    await settle();
    for (const p of target.querySelectorAll<HTMLElement>(".mermaid-viewer")) {
      p.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
  });

  it("clicking a link in the content does not open the preview", async () => {
    viewer = mount(ReadOnlyViewer, {
      target,
      props: { content: "[a link](https://example.com)\n\n" + diagram },
    });
    await settle();
    const link = target.querySelector(".markdown a");
    expect(link).not.toBeNull();
    link!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
  });

  it("clicking a link inside the diagram SVG does not open the preview", async () => {
    renderMermaidMock.mockImplementation(
      async () => '<svg><a href="https://example.com"><text>n</text></a></svg>',
    );
    viewer = mount(ReadOnlyViewer, { target, props: { content: diagram } });
    await settle();
    const inner = target.querySelector(".mermaid-viewer svg a text");
    expect(inner).not.toBeNull();
    inner!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
  });

  it("a ctrl+click does not open the preview", async () => {
    viewer = mount(ReadOnlyViewer, { target, props: { content: diagram } });
    await settle();
    const svg = target.querySelector(".mermaid-viewer svg");
    svg!.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
  });

  it("a click that ends a drag-selection does not open the preview", async () => {
    viewer = mount(ReadOnlyViewer, { target, props: { content: diagram } });
    await settle();
    const svg = target.querySelector(".mermaid-viewer svg");
    // A live range, then a plain click: a full pointer sequence (user-event
    // style) would clear the selection before the handler runs.
    const range = document.createRange();
    range.selectNodeContents(target);
    window.getSelection()?.addRange(range);
    expect(window.getSelection()?.toString()).not.toBe("");
    svg!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();
  });

  it("Enter on the focused diagram opens the preview", async () => {
    viewer = mount(ReadOnlyViewer, { target, props: { content: diagram } });
    await settle();
    const placeholder = target.querySelector<HTMLElement>('.mermaid-viewer[data-state="ok"]');
    expect(placeholder).not.toBeNull();
    placeholder!.focus();
    placeholder!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(openMermaidWindowMock).toHaveBeenCalledWith("graph TD\n    A --> B");
  });

  it("Space on the focused diagram opens the preview and is prevented", async () => {
    viewer = mount(ReadOnlyViewer, { target, props: { content: diagram } });
    await settle();
    const placeholder = target.querySelector<HTMLElement>('.mermaid-viewer[data-state="ok"]');
    placeholder!.focus();
    const e = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    placeholder!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(openMermaidWindowMock).toHaveBeenCalledWith("graph TD\n    A --> B");
  });

  it("keeps a stale ok from being clickable while a re-render is in flight", async () => {
    let release: (svg: string) => void = () => {};
    renderMermaidMock.mockImplementation(async () => {
      const gate = Promise.withResolvers<string>();
      release = gate.resolve;
      return gate.promise;
    });
    viewer = mount(ReadOnlyViewer, { target, props: { content: diagram } });
    await settle(); // first batch started, its call is gated
    release("<svg>one</svg>");
    await settle();
    const placeholder = target.querySelector<HTMLElement>(".mermaid-viewer");
    expect(placeholder?.dataset.state).toBe("ok");

    // A theme change re-renders the SAME placeholders (the HTML is
    // unchanged) — the stale "ok" must be gone while the new render
    // is in flight.
    document.documentElement.dataset.theme = "dark";
    setAppTheme("dark");
    await tick(); // effect flush: the batch stamped pending and is gated
    expect(placeholder?.dataset.state).toBe("pending");
    expect(placeholder?.textContent).toBe("one"); // the old SVG is still shown
    // The interactive affordances are stripped while pending, so keyboard
    // focus cannot land on a placeholder mid-re-render.
    expect(placeholder?.hasAttribute("tabindex")).toBe(false);
    expect(placeholder?.hasAttribute("role")).toBe(false);
    expect(placeholder?.hasAttribute("aria-label")).toBe(false);
    placeholder!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openMermaidWindowMock).not.toHaveBeenCalled();

    release("<svg>two</svg>");
    await settle();
    expect(placeholder?.dataset.state).toBe("ok");
    expect(placeholder?.textContent).toBe("two");
    placeholder!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openMermaidWindowMock).toHaveBeenCalledWith("graph TD\n    A --> B");
    // Mirror the settings-store flow: resolve "dark" back to "light".
    document.documentElement.dataset.theme = "light";
    setAppTheme("light");
  });
});
