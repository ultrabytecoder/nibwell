import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import { PluginRegistry } from "$lib/plugins/registry.svelte";
import { PluginManager } from "$lib/plugins/manager.svelte";
import { SettingsStore } from "$lib/stores/settings.svelte";
import { createEditor, getMarkdown } from "$lib/tiptap/editor";
import { renderMarkdown } from "$lib/utils/markdown";
import { pluginRegistry } from "$lib/plugins/registry.svelte";
import PromptDialog from "$lib/components/Common/PromptDialog.svelte";
import type { PluginContext, PluginInfo } from "$lib/plugins/types";

vi.mock("$lib/ipc/commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/ipc/commands")>();
  return {
    ...actual,
    listPlugins: vi.fn<() => Promise<PluginInfo[]>>().mockResolvedValue([]),
    readPluginData: vi.fn().mockResolvedValue({}),
    writePluginData: vi.fn().mockResolvedValue(undefined),
    readPluginCss: vi.fn().mockResolvedValue(null),
    pluginHttpRequest: vi.fn().mockResolvedValue({ status: 200, ok: true, headers: {}, body: "{}" }),
    setSettings: vi.fn().mockResolvedValue(undefined),
  };
});

import * as ipc from "$lib/ipc/commands";

describe("PluginRegistry", () => {
  it("registers and disposes commands, toolbar buttons, and hooks", async () => {
    const reg = new PluginRegistry();
    const d1 = reg.registerCommand("demo", {
      id: "greet",
      label: "Greet",
      run: () => {},
    });
    const d2 = reg.registerToolbarButton("demo", {
      id: "btn",
      label: "Click Me",
      onClick: () => {},
    });
    const d3 = reg.registerBeforeSaveHook("demo", (doc) => doc.content.trimEnd() + "\n");

    expect(reg.commands).toHaveLength(1);
    expect(reg.toolbarButtons).toHaveLength(1);

    const transformed = await reg.runBeforeSave({
      path: "/a.md",
      name: "a.md",
      kind: "markdown",
      content: "hello   ",
      dirty: true,
    });
    expect(transformed).toBe("hello\n");

    d1.dispose();
    d2.dispose();
    d3.dispose();
    expect(reg.commands).toHaveLength(0);
    expect(reg.toolbarButtons).toHaveLength(0);
  });

  it("isolates hook errors without breaking other plugins", async () => {
    const reg = new PluginRegistry();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    reg.registerBeforeSaveHook("bad", () => {
      throw new Error("boom");
    });
    reg.registerBeforeSaveHook("good", (doc) => doc.content + "!");

    const out = await reg.runBeforeSave({
      path: "/a.md",
      name: "a.md",
      kind: "markdown",
      content: "hi",
      dirty: true,
    });
    expect(out).toBe("hi!");
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("supports custom fence blocks in TipTap round-trip and ReadOnlyViewer markdown", () => {
    const d = pluginRegistry.registerFenceBlock("chart-plugin", {
      language: "chart",
      render: (src, el) => {
        el.textContent = `CHART:${src.trim()}`;
      },
    });

    try {
      const md = "# Title\n\n```chart\na,b\n1,2\n```\n";
      const ed = createEditor({
        content: md,
        extraExtensions: pluginRegistry.allTipTapExtensions,
      });
      expect(getMarkdown(ed)).toBe(md.trimEnd());
      ed.destroy();

      const html = renderMarkdown(md);
      expect(html).toContain('class="plugin-fence-viewer"');
      expect(html).toContain('data-plugin-lang="chart"');
    } finally {
      d.dispose();
    }
  });
});

describe("PluginManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("activates enabled plugins, updates settings, and cleans up on disable", async () => {
    const reg = new PluginRegistry();
    const settings = new SettingsStore();
    settings.enabledPlugins = ["demo"];

    vi.mocked(ipc.listPlugins).mockResolvedValue([
      {
        id: "demo",
        dir: "/plugins/demo",
        manifest: {
          id: "demo",
          name: "Demo",
          version: "1.0.0",
          main: "main.js",
          settings: [{ key: "greeting", label: "Greeting", type: "string", default: "Hello" }],
        },
      },
    ]);

    const deactivated = vi.fn();
    let capturedCtx: PluginContext | null = null;
    const manager = new PluginManager(
      settings,
      {
        getActiveDocument: () => null,
        getTipTap: () => null,
        applyMarkdown: () => {},
      },
      {
        registry: reg,
        loadModule: async () => ({
          default: {
            activate(ctx: PluginContext) {
              capturedCtx = ctx;
              ctx.toolbar.registerButton({ id: "b1", label: "Demo", onClick: () => {} });
            },
            deactivate: deactivated,
          },
        }),
      },
    );

    await manager.discoverAndLoad();
    expect(manager.entries).toHaveLength(1);
    expect(manager.entries[0].active).toBe(true);
    expect(reg.toolbarButtons).toHaveLength(1);
    expect(capturedCtx!.settings.get("greeting")).toBe("Hello");

    const onChange = vi.fn();
    capturedCtx!.settings.onChange(onChange);
    await manager.updateSetting("demo", "greeting", "Hi");
    expect(onChange).toHaveBeenCalledWith("greeting", "Hi");
    expect(ipc.writePluginData).toHaveBeenCalledWith("demo", { greeting: "Hi" });

    await manager.setEnabled("demo", false);
    expect(deactivated).toHaveBeenCalledTimes(1);
    expect(reg.toolbarButtons).toHaveLength(0);
    expect(manager.entries[0].active).toBe(false);
  });

  it("cleans up partial registrations when activate throws", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const reg = new PluginRegistry();
    const settings = new SettingsStore();
    settings.enabledPlugins = ["crasher"];

    vi.mocked(ipc.listPlugins).mockResolvedValue([
      {
        id: "crasher",
        dir: "/plugins/crasher",
        manifest: { id: "crasher", name: "Crasher", version: "1.0.0", main: "main.js" },
      },
    ]);

    const manager = new PluginManager(
      settings,
      {
        getActiveDocument: () => null,
        getTipTap: () => null,
        applyMarkdown: () => {},
      },
      {
        registry: reg,
        loadModule: async () => ({
          default: {
            activate(ctx: PluginContext) {
              ctx.toolbar.registerButton({ id: "leak", label: "Leak", onClick: () => {} });
              throw new Error("activation boom");
            },
          },
        }),
      },
    );

    await manager.discoverAndLoad();
    expect(manager.entries[0].active).toBe(false);
    expect(manager.entries[0].error).toContain("activation boom");
    expect(reg.toolbarButtons).toHaveLength(0);
    errSpy.mockRestore();
  });
});

describe("PromptDialog", () => {
  it("submits entered text and cancels on Escape", async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const { getByRole } = render(PromptDialog, {
      props: {
        title: "Send to Gaimode",
        message: "Enter prompt",
        multiline: true,
        confirmLabel: "Send",
        onSubmit,
        onCancel,
      },
    });

    const ta = getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(ta, { target: { value: "Summarize this" } });
    await fireEvent.click(getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledWith("Summarize this");

    await fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
  });
});
