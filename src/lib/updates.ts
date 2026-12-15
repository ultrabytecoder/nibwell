/**
 * Update installation flow: ask the updater for the announced release,
 * download + verify + install it, then relaunch the app.
 *
 * Kept in a module (instead of a component) so both the settings panel
 * and the update banner share one code path, and it is testable.
 */
import { check as checkUpdater } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export class NoUpdateError extends Error {
  constructor() {
    super("No update available");
    this.name = "NoUpdateError";
  }
}

/**
 * Download and install the pending update, then relaunch.
 * Resolves only right before the process exits (relaunch) — callers can
 * assume the app is going away.
 *
 * @throws NoUpdateError when the endpoint reports no newer version.
 */
export async function installUpdate(): Promise<void> {
  const update = await checkUpdater();
  if (!update) throw new NoUpdateError();
  await update.downloadAndInstall();
  await relaunch();
}
