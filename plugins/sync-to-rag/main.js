/**
 * Nibwell plugin: Sync to Nibwell RAG
 *
 * - Hooks `onFileSave` to debounce saves of Markdown files and call
 *   `POST /api/v1/index/file` on the local nibwell-rag orchestrator.
 * - Background autosave syncs fail silently (console-logged only) when
 *   nibwell-rag is unreachable or busy, while manual commands show toasts.
 * - Registers Command Palette commands for immediate single-file indexing
 *   and full-corpus re-indexing.
 */

const DEFAULT_ENDPOINT = "http://127.0.0.1:8000";
const DEFAULT_DEBOUNCE_MS = 2000;
const CONFLICT_RETRY_MS = 5000;

export default {
  /** @param {import("../../src/lib/plugins/types").PluginContext} ctx */
  activate(ctx) {
    /** @type {Map<string, ReturnType<typeof setTimeout>>} */
    const timers = new Map();
    /** @type {Set<string>} */
    const retriedConflicts = new Set();
    let disposed = false;

    const clearAllTimers = () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      retriedConflicts.clear();
    };

    const getEndpoint = () =>
      String(ctx.settings.get("endpoint") || DEFAULT_ENDPOINT).replace(/\/+$/, "");

    const getDebounceMs = () => {
      const raw = Number(ctx.settings.get("debounceMs"));
      return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_DEBOUNCE_MS;
    };

    /**
     * @param {string} filePath
     * @param {{ manual?: boolean }} [opts]
     */
    const syncFile = async (filePath, opts = {}) => {
      if (disposed || !filePath) return;
      const manual = Boolean(opts.manual);
      const notify = manual || Boolean(ctx.settings.get("notifyOnAutoSync"));
      const endpoint = getEndpoint();

      try {
        const res = await ctx.net.request({
          method: "POST",
          url: `${endpoint}/api/v1/index/file`,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: filePath }),
          timeoutMs: 30000,
        });

        if (res.status === 409) {
          if (manual) {
            ctx.ui.toast.info("Nibwell RAG is busy indexing — try again shortly.");
          } else if (!retriedConflicts.has(filePath) && !disposed) {
            retriedConflicts.add(filePath);
            const retryTimer = setTimeout(() => {
              timers.delete(filePath);
              void syncFile(filePath, { manual: false });
            }, CONFLICT_RETRY_MS);
            timers.set(filePath, retryTimer);
          }
          return;
        }

        retriedConflicts.delete(filePath);

        if (!res.ok) {
          console.warn(`[sync-to-rag] HTTP ${res.status} indexing ${filePath}`);
          if (manual) {
            ctx.ui.toast.error(`Nibwell RAG returned HTTP ${res.status}`);
          }
          return;
        }

        let chunks = null;
        try {
          const parsed = JSON.parse(res.body);
          if (typeof parsed.chunks === "number") chunks = parsed.chunks;
        } catch {
          // ignore non-JSON body
        }

        if (notify) {
          const detail = chunks !== null ? ` (${chunks} chunk${chunks === 1 ? "" : "s"})` : "";
          ctx.ui.toast.success(`Indexed in Nibwell RAG${detail}`);
        }
      } catch (err) {
        console.debug("[sync-to-rag] request failed:", err);
        if (manual) {
          ctx.ui.toast.error("Could not reach Nibwell RAG — make sure the service is running.");
        }
      }
    };

    /** @param {string} filePath */
    const scheduleSync = (filePath) => {
      const existing = timers.get(filePath);
      if (existing) clearTimeout(existing);
      retriedConflicts.delete(filePath);

      const delay = getDebounceMs();
      const timer = setTimeout(() => {
        timers.delete(filePath);
        void syncFile(filePath, { manual: false });
      }, delay);
      timers.set(filePath, timer);
    };

    const isMarkdownActive = () => {
      const doc = ctx.editor.getActiveDocument();
      return Boolean(doc && doc.kind === "markdown");
    };

    ctx.hooks.onFileSave((doc) => {
      if (ctx.settings.get("autoSyncOnSave") === false) return;
      if (!doc || doc.kind !== "markdown" || !doc.path) return;
      scheduleSync(doc.path);
    });

    ctx.commands.register({
      id: "sync-active-file",
      label: "RAG: Index Active File Now",
      category: "Plugins",
      when: isMarkdownActive,
      run: async () => {
        const doc = ctx.editor.getActiveDocument();
        if (!doc || doc.kind !== "markdown") {
          ctx.ui.toast.info("Open a Markdown (.md) file first.");
          return;
        }
        const existing = timers.get(doc.path);
        if (existing) {
          clearTimeout(existing);
          timers.delete(doc.path);
        }
        await syncFile(doc.path, { manual: true });
      },
    });

    ctx.commands.register({
      id: "reindex-all",
      label: "RAG: Full Reindex",
      category: "Plugins",
      run: async () => {
        const endpoint = getEndpoint();
        ctx.ui.toast.info("Starting full Nibwell RAG re-index…");
        try {
          const res = await ctx.net.request({
            method: "POST",
            url: `${endpoint}/api/v1/index`,
            timeoutMs: 300000,
          });
          if (res.status === 409) {
            ctx.ui.toast.info("Nibwell RAG is already indexing.");
            return;
          }
          if (!res.ok) {
            ctx.ui.toast.error(`Nibwell RAG returned HTTP ${res.status}`);
            return;
          }
          let summary = "";
          try {
            const parsed = JSON.parse(res.body);
            if (typeof parsed.files_indexed === "number" && typeof parsed.chunks === "number") {
              summary = ` (${parsed.files_indexed} files, ${parsed.chunks} chunks)`;
            }
          } catch {
            // ignore
          }
          ctx.ui.toast.success(`Full re-index complete${summary}`);
        } catch (err) {
          console.debug("[sync-to-rag] full reindex failed:", err);
          ctx.ui.toast.error("Could not reach Nibwell RAG — make sure the service is running.");
        }
      },
    });

    ctx.onCleanup(() => {
      disposed = true;
      clearAllTimers();
    });
  },

  deactivate() {},
};
