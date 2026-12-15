/**
 * Toast notification queue.
 *
 * A single module-level store so `toasts.error(...)` can be called from
 * anywhere (stores, TipTap extension callbacks, page handlers) without
 * threading the queue through props. `Toasts.svelte` renders the queue.
 *
 * Environment-safe: no DOM or Tauri dependencies; timers use `setTimeout`,
 * so tests can drive them with fake timers.
 */

export type ToastKind = "info" | "success" | "error";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

/** Auto-dismiss delay. */
const TOAST_MS = 4000;
/** Maximum simultaneous toasts (oldest are dropped). */
export const MAX_TOASTS = 5;

let nextId = 1;

export class ToastStore {
  items = $state<ToastItem[]>([]);

  /** Push a toast (auto-dismisses after `TOAST_MS`). */
  push(kind: ToastKind, message: string): number {
    const id = nextId++;
    this.items = [...this.items, { id, kind, message }].slice(-MAX_TOASTS);
    setTimeout(() => this.dismiss(id), TOAST_MS);
    return id;
  }

  /** Remove a toast by id (no-op if it is already gone). */
  dismiss(id: number): void {
    if (!this.items.some((t) => t.id === id)) return;
    this.items = this.items.filter((t) => t.id !== id);
  }

  success(message: string): number {
    return this.push("success", message);
  }

  error(message: string): number {
    return this.push("error", message);
  }

  info(message: string): number {
    return this.push("info", message);
  }
}

/** The app-wide queue. */
export const toasts = new ToastStore();
