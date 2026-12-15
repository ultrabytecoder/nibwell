/**
 * MermaidEditView tests: split-view render, debounced re-render, error and
 * empty states, inert SVG host, save/cancel emission. The render layer is
 * mocked (no getBBox in jsdom).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";

const { renderMermaidMock } = vi.hoisted(() => ({
  renderMermaidMock: vi.fn(async (_source: string, _theme: string) => "<svg>mock</svg>"),
}));
vi.mock("$lib/utils/mermaid", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/utils/mermaid")>();
  return { ...actual, renderMermaid: renderMermaidMock };
});

import MermaidEditView from "$lib/components/Common/MermaidEditView.svelte";

interface RenderArgs {
  source: string;
  notice?: string | null;
}

function mountView(
  args: RenderArgs,
  callbacks: {
    onSave?: (source: string) => void;
    onCancel?: () => void;
    onDirtyChange?: (dirty: boolean) => void;
  } = {},
) {
  const target = document.createElement("div");
  document.body.appendChild(target);

  const component = mount(MermaidEditView, {
    target,
    props: {
      initialSource: args.source,
      notice: args.notice ?? null,
      onDirtyChange: callbacks.onDirtyChange,
      onSave: callbacks.onSave ?? (() => {}),
      onCancel: callbacks.onCancel ?? (() => {}),
    },
  });

  function setSource(v: string) {
    const textarea = target.querySelector("textarea")!;
    textarea.value = v;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  return {
    target,
    /** Simulate typing (sets the textarea value + dispatches input). */
    setSource,
    get draft() {
      return (target.querySelector("textarea") as HTMLTextAreaElement)?.value ?? "";
    },
    cleanup() {
      unmount(component as Parameters<typeof unmount>[0]);
      target.remove();
    },
  };
}

/** Let the debounced render settle. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 400));
  await tick();
}

beforeEach(() => {
  renderMermaidMock.mockClear();
  renderMermaidMock.mockImplementation(async () => "<svg>mock</svg>");
});

describe("MermaidEditView", () => {
  it("renders the split view with a source textarea and a live preview", async () => {
    const h = mountView({ source: "graph TD\n    A --> B\n" });
    await settle();
    const textarea = h.target.querySelector("textarea");
    expect(textarea).not.toBeNull();
    expect(textarea?.getAttribute("aria-label")).toBe("Mermaid source");
    const preview = h.target.querySelector(".svg-host");
    expect(preview).not.toBeNull();
    // Only the SVG host is inert.
    expect(preview?.hasAttribute("inert")).toBe(true);
    // The action buttons are present.
    const buttons = Array.from(h.target.querySelectorAll("button")).map((b) =>
      b.textContent?.trim(),
    );
    expect(buttons).toContain("Cancel");
    expect(buttons).toContain("Save");
    h.cleanup();
  });

  it("shows the error state immediately when the diagram is broken at open", async () => {
    renderMermaidMock.mockRejectedValue(new Error("Parse error in line 1"));
    const h = mountView({ source: "graph TD\n NOT A REAL NODE\n" });
    await settle();
    const errorBox = h.target.querySelector(".mermaid-error");
    expect(errorBox).not.toBeNull();
    expect(errorBox?.textContent).toContain("Parse error");
    expect(errorBox?.getAttribute("role")).toBe("alert");
    h.cleanup();
  });

  it("shows the empty state for an empty source", async () => {
    const h = mountView({ source: "" });
    await settle();
    expect(h.target.querySelector(".mermaid-empty")).not.toBeNull();
    h.cleanup();
  });

  it("re-renders the preview while typing (debounced)", async () => {
    const h = mountView({ source: "graph TD\n    A --> B\n" });
    await settle();
    renderMermaidMock.mockClear();
    h.setSource("graph TD\n    A --> C\n");
    await new Promise((r) => setTimeout(r, 50));
    // Debounced — no synchronous render.
    expect(renderMermaidMock).not.toHaveBeenCalled();
    await settle();
    expect(renderMermaidMock).toHaveBeenCalled();
    h.cleanup();
  });

  it("keeps the last valid SVG (dimmed) with the error pill while the source is temporarily invalid", async () => {
    renderMermaidMock.mockImplementation(async (source: string) => {
      // Simulate: valid render succeeds, broken source fails.
      if (source.trim().startsWith("graph TD\n    A --> C")) throw new Error("broken while typing");
      return "<svg>mock</svg>";
    });
    const h = mountView({ source: "graph TD\n    A --> B\n" });
    await settle();
    expect(h.target.querySelector(".diagram")).not.toBeNull();

    h.setSource("graph TD\n    A --> C\n");
    await settle();
    const dimmed = h.target.querySelector(".diagram.dimmed");
    expect(dimmed).not.toBeNull();
    const pill = h.target.querySelector(".preview-error");
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toContain("broken while typing");
    expect(pill?.getAttribute("role")).toBe("alert");
    h.cleanup();
  });

  it("calls onSave when Save is pressed", async () => {
    const onSave = vi.fn();
    const h = mountView({ source: "graph TD\n    A --> B\n" }, { onSave });
    await settle();
    const saveBtn = Array.from(h.target.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Save",
    );
    expect(saveBtn).toBeTruthy();
    saveBtn!.click();
    await tick();
    expect(onSave).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it("calls onCancel when Cancel / Esc are pressed", async () => {
    const onCancel = vi.fn();
    const h = mountView({ source: "graph TD\n    A --> B\n" }, { onCancel });
    await settle();
    const cancelBtn = Array.from(h.target.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    cancelBtn!.click();
    await tick();
    expect(onCancel).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    expect(onCancel).toHaveBeenCalledTimes(2);
    h.cleanup();
  });

  it("renders the notice banner when provided", async () => {
    const h = mountView({ source: "graph TD\n    A --> B\n", notice: "Finish editing first" });
    await settle();
    const banner = h.target.querySelector(".notice");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Finish editing first");
    expect(banner?.getAttribute("role")).toBe("alert");
    h.cleanup();
  });
});
