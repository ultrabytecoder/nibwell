import type { PluginConfirmOptions, PluginPromptOptions } from "$lib/plugins/types";

export interface ActivePrompt {
  kind: "prompt";
  options: PluginPromptOptions;
  resolve: (value: string | null) => void;
}

export interface ActiveConfirm {
  kind: "confirm";
  options: PluginConfirmOptions;
  resolve: (value: boolean) => void;
}

export type ActivePluginDialog = ActivePrompt | ActiveConfirm;

/**
 * Module-level rune store backing `ctx.ui.prompt(...)` and `ctx.ui.confirm(...)`.
 * Mirrors `toast.svelte.ts` / `mermaid-context-menu.svelte.ts`.
 */
class PluginDialogStore {
  active = $state<ActivePluginDialog | null>(null);

  prompt(options: PluginPromptOptions): Promise<string | null> {
    this.cancelActive();
    return new Promise<string | null>((resolve) => {
      this.active = { kind: "prompt", options, resolve };
    });
  }

  confirm(options: PluginConfirmOptions): Promise<boolean> {
    this.cancelActive();
    return new Promise<boolean>((resolve) => {
      this.active = { kind: "confirm", options, resolve };
    });
  }

  submitPrompt(value: string): void {
    const cur = this.active;
    if (cur?.kind !== "prompt") return;
    this.active = null;
    cur.resolve(value);
  }

  resolveConfirm(value: boolean): void {
    const cur = this.active;
    if (cur?.kind !== "confirm") return;
    this.active = null;
    cur.resolve(value);
  }

  cancelActive(): void {
    const cur = this.active;
    if (!cur) return;
    this.active = null;
    if (cur.kind === "prompt") cur.resolve(null);
    else cur.resolve(false);
  }
}

export const pluginDialog = new PluginDialogStore();
