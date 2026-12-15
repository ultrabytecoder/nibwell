<script lang="ts">
  import type { SettingsStore } from "$lib/stores/settings.svelte";
  import type { PluginManager } from "$lib/plugins/manager.svelte";
  import type { UpdateInfo } from "$lib/ipc/commands";
  import { trapFocus } from "$lib/utils/focus-trap";

  type TabId = "editor" | "appearance" | "files" | "plugins" | "updates" | "advanced";

  const TABS: { id: TabId; label: string }[] = [
    { id: "editor", label: "Editor" },
    { id: "appearance", label: "Appearance" },
    { id: "files", label: "Files" },
    { id: "plugins", label: "Plugins" },
    { id: "updates", label: "Updates" },
    { id: "advanced", label: "Advanced" },
  ];

  interface Props {
    settings: SettingsStore;
    pluginManager?: PluginManager;
    updateInfo: UpdateInfo | null;
    updateChecking: boolean;
    updateError: string | null;
    onCheckNow: () => void;
    onInstall: () => void;
    onClose: () => void;
  }

  let {
    settings,
    pluginManager,
    updateInfo,
    updateChecking,
    updateError,
    onCheckNow,
    onInstall,
    onClose,
  }: Props = $props();

  let expandedPlugin = $state<string | null>(null);

  let tab = $state<TabId>("editor");

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onClose();
  }

  /** Parse a numeric field, ignoring empty/NaN so partial input is safe. */
  function num(e: Event, apply: (v: number) => void) {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    if (!Number.isNaN(v)) apply(v);
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="overlay" role="presentation" onclick={onClose}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="panel"
    role="dialog"
    aria-modal="true"
    tabindex="-1"
    aria-label="Settings"
    use:trapFocus
    onclick={(e) => e.stopPropagation()}
  >
    <div class="head">
      <h2>Settings</h2>
      <button class="x" title="Close (Esc)" aria-label="Close" onclick={onClose}>×</button>
    </div>

    <div class="body">
      <div class="tabs" role="tablist">
        {#each TABS as t (t.id)}
          <button
            class="tab"
            role="tab"
            aria-selected={tab === t.id}
            class:active={tab === t.id}
            onclick={() => (tab = t.id)}
          >
            {t.label}
          </button>
        {/each}
      </div>

      <div class="content">
        {#if tab === "editor"}
          <label class="field">
            <span>Font family</span>
            <input
              type="text"
              value={settings.fontFamily}
              oninput={(e) => settings.setFontFamily((e.currentTarget as HTMLInputElement).value)}
            />
          </label>
          <label class="field row">
            <span>Font size</span>
            <span class="ctl">
              <input
                type="range"
                min="8"
                max="32"
                step="1"
                value={settings.fontSize}
                oninput={(e) =>
                  settings.setFontSize(Number((e.currentTarget as HTMLInputElement).value))}
              />
              <em>{settings.fontSize}px</em>
            </span>
          </label>
          <label class="field row">
            <span>Tab size</span>
            <span class="ctl">
              <input
                type="range"
                min="1"
                max="8"
                step="1"
                value={settings.tabSize}
                oninput={(e) =>
                  settings.setTabSize(Number((e.currentTarget as HTMLInputElement).value))}
              />
              <em>{settings.tabSize}</em>
            </span>
          </label>
          <label class="field">
            <span>Autosave delay (ms)</span>
            <input
              type="number"
              min="100"
              max="60000"
              step="100"
              value={settings.autosaveIntervalMs}
              onchange={(e) => num(e, settings.setAutosaveIntervalMs)}
            />
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={settings.enableMath}
              onchange={() => settings.setEnableMath(!settings.enableMath)}
            />
            <span>Enable math (KaTeX)</span>
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={settings.enableFootnotes}
              onchange={() => settings.setEnableFootnotes(!settings.enableFootnotes)}
            />
            <span>Enable footnotes</span>
          </label>
        {:else if tab === "appearance"}
          <label class="field">
            <span>Theme</span>
            <select
              value={settings.theme}
              onchange={(e) =>
                settings.setTheme(
                  (e.currentTarget as HTMLSelectElement).value as "light" | "dark" | "system",
                )}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
        {:else if tab === "files"}
          <label class="check">
            <input
              type="checkbox"
              checked={settings.showHiddenFiles}
              onchange={() => settings.setShowHiddenFiles(!settings.showHiddenFiles)}
            />
            <span>Show hidden files</span>
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={settings.watchPolling}
              onchange={() => settings.setWatchPolling(!settings.watchPolling)}
            />
            <span>Use polling for file watching (network drives)</span>
          </label>
          {#if settings.watchPolling}
            <label class="field">
              <span>Poll interval (ms)</span>
              <input
                type="number"
                min="200"
                max="60000"
                step="100"
                value={settings.watchPollIntervalMs}
                onchange={(e) => num(e, settings.setWatchPollIntervalMs)}
              />
            </label>
          {/if}
          <label class="field">
            <span>Large file threshold (KB)</span>
            <input
              type="number"
              min="1"
              value={settings.largeFileThresholdKb}
              onchange={(e) => num(e, settings.setLargeFileThresholdKb)}
            />
            <small>Files above this open in plain code mode.</small>
          </label>
        {:else if tab === "updates"}
          <label class="check">
            <input
              type="checkbox"
              checked={settings.autoUpdate}
              onchange={() => settings.setAutoUpdate(!settings.autoUpdate)}
            />
            <span>Check for updates on startup</span>
          </label>
          <div class="rowbtns">
            <button class="btn" onclick={onCheckNow} disabled={updateChecking}>
              {updateChecking ? "Checking…" : "Check now"}
            </button>
            {#if updateInfo}
              <button class="btn primary" onclick={onInstall}>Restart to update</button>
            {/if}
          </div>
          {#if updateInfo}
            <p class="note ok">
              Nibwell {updateInfo.version} is available
              {#if updateInfo.date}(published {updateInfo.date}){/if}.
            </p>
          {:else if updateError}
            <p class="note err">Update check failed: {updateError}</p>
          {:else}
            <p class="note">No update information yet — press “Check now”.</p>
          {/if}
        {:else if tab === "advanced"}
          <label class="field">
            <span>Log level</span>
            <select
              value={settings.logLevel}
              onchange={(e) =>
                settings.setLogLevel(
                  (e.currentTarget as HTMLSelectElement).value as Parameters<
                    SettingsStore["setLogLevel"]
                  >[0],
                )}
            >
              <option value="error">Error</option>
              <option value="warn">Warn</option>
              <option value="info">Info</option>
              <option value="debug">Debug</option>
              <option value="trace">Trace</option>
            </select>
          </label>
          <label class="field">
            <span>Language</span>
            <input
              type="text"
              value={settings.language}
              oninput={(e) => settings.setLanguage((e.currentTarget as HTMLInputElement).value)}
            />
            <small>UI locale (more languages coming soon).</small>
          </label>
        {:else if tab === "plugins"}
          <div class="plugins-bar">
            <p class="plugins-note">
              Plugins run in the editor with full access. Only enable plugins you trust.
            </p>
            <div class="plugins-actions">
              <button
                class="btn"
                onclick={() => void pluginManager?.openFolder()}
                disabled={!pluginManager}>Open Plugins Folder</button
              >
              <button
                class="btn"
                onclick={() => void pluginManager?.reloadAll()}
                disabled={!pluginManager || pluginManager.loading}>Reload All</button
              >
            </div>
          </div>

          {#if !pluginManager || pluginManager.entries.length === 0}
            <p class="plugins-empty">
              No plugins found. Add a plugin folder with <code>manifest.json</code> and
              <code>main.js</code> inside your plugins folder, then click <strong>Reload All</strong>.
            </p>
          {:else}
            <div class="plugin-list">
              {#each pluginManager.entries as entry (entry.info.id)}
                {@const manifest = entry.info.manifest}
                {@const hasSettings = (manifest?.settings?.length ?? 0) > 0}
                <div class="plugin-card" class:has-error={!!entry.error}>
                  <div class="plugin-row">
                    <div class="plugin-meta">
                      <div class="plugin-title">
                        <strong>{manifest?.name ?? entry.info.id}</strong>
                        {#if manifest?.version}
                          <span class="plugin-ver">v{manifest.version}</span>
                        {/if}
                        {#if manifest?.author}
                          <span class="plugin-author">by {manifest.author}</span>
                        {/if}
                      </div>
                      {#if manifest?.description}
                        <p class="plugin-desc">{manifest.description}</p>
                      {/if}
                      {#if entry.error}
                        <p class="plugin-err">⚠ {entry.error}</p>
                      {/if}
                    </div>
                    <div class="plugin-controls">
                      {#if hasSettings}
                        <button
                          class="btn sm"
                          onclick={() =>
                            (expandedPlugin =
                              expandedPlugin === entry.info.id ? null : entry.info.id)}
                        >
                          {expandedPlugin === entry.info.id ? "Hide settings" : "Settings"}
                        </button>
                      {/if}
                      <button
                        class="btn sm"
                        title="Reload plugin"
                        onclick={() => void pluginManager.reload(entry.info.id)}
                        disabled={!entry.enabled}
                      >
                        Reload
                      </button>
                      <label class="plugin-toggle">
                        <input
                          type="checkbox"
                          checked={entry.enabled}
                          disabled={!!entry.info.error}
                          onchange={() =>
                            void pluginManager.setEnabled(entry.info.id, !entry.enabled)}
                        />
                        <span>{entry.enabled ? "Enabled" : "Disabled"}</span>
                      </label>
                    </div>
                  </div>

                  {#if hasSettings && expandedPlugin === entry.info.id && manifest?.settings}
                    <div class="plugin-settings">
                      {#each manifest.settings as field (field.key)}
                        {@const curVal = entry.settings[field.key]}
                        {#if field.type === "boolean"}
                          <label class="check">
                            <input
                              type="checkbox"
                              checked={Boolean(curVal)}
                              onchange={(e) =>
                                void pluginManager.updateSetting(
                                  entry.info.id,
                                  field.key,
                                  (e.currentTarget as HTMLInputElement).checked,
                                )}
                            />
                            <span>{field.label}</span>
                          </label>
                          {#if field.description}
                            <small class="setting-desc">{field.description}</small>
                          {/if}
                        {:else if field.type === "select"}
                          <label class="field">
                            <span>{field.label}</span>
                            <select
                              value={String(curVal ?? "")}
                              onchange={(e) =>
                                void pluginManager.updateSetting(
                                  entry.info.id,
                                  field.key,
                                  (e.currentTarget as HTMLSelectElement).value,
                                )}
                            >
                              {#each field.options ?? [] as opt (opt.value)}
                                <option value={opt.value}>{opt.label}</option>
                              {/each}
                            </select>
                            {#if field.description}<small>{field.description}</small>{/if}
                          </label>
                        {:else if field.type === "number"}
                          <label class="field">
                            <span>{field.label}</span>
                            <input
                              type="number"
                              value={Number(curVal ?? 0)}
                              placeholder={field.placeholder}
                              onchange={(e) =>
                                num(e, (v) =>
                                  void pluginManager.updateSetting(entry.info.id, field.key, v),
                                )}
                            />
                            {#if field.description}<small>{field.description}</small>{/if}
                          </label>
                        {:else if field.type === "textarea"}
                          <label class="field">
                            <span>{field.label}</span>
                            <textarea
                              rows="3"
                              value={String(curVal ?? "")}
                              placeholder={field.placeholder}
                              onchange={(e) =>
                                void pluginManager.updateSetting(
                                  entry.info.id,
                                  field.key,
                                  (e.currentTarget as HTMLTextAreaElement).value,
                                )}
                            ></textarea>
                            {#if field.description}<small>{field.description}</small>{/if}
                          </label>
                        {:else}
                          <label class="field">
                            <span>{field.label}</span>
                            <input
                              type="text"
                              value={String(curVal ?? "")}
                              placeholder={field.placeholder}
                              onchange={(e) =>
                                void pluginManager.updateSetting(
                                  entry.info.id,
                                  field.key,
                                  (e.currentTarget as HTMLInputElement).value,
                                )}
                            />
                            {#if field.description}<small>{field.description}</small>{/if}
                          </label>
                        {/if}
                      {/each}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 60;
  }

  .panel {
    background: var(--bg-raised, #fff);
    color: inherit;
    border-radius: 12px;
    width: min(560px, calc(100vw - 2rem));
    max-height: calc(100vh - 2rem);
    display: flex;
    flex-direction: column;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 1rem 1.25rem 0.75rem;
  }

  .head h2 {
    margin: 0;
    font-size: 1.05rem;
  }

  .x {
    border: none;
    background: transparent;
    color: inherit;
    font-size: 1.3rem;
    line-height: 1;
    cursor: pointer;
    padding: 2px 8px;
    border-radius: 6px;
  }

  .x:hover {
    background: rgba(127, 127, 127, 0.18);
  }

  .body {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0 1.25rem 1.25rem;
  }

  .tabs {
    display: flex;
    gap: 2px;
    border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.25));
    margin-bottom: 1rem;
  }

  .tab {
    border: none;
    background: transparent;
    color: inherit;
    opacity: 0.6;
    padding: 8px 12px;
    font-size: 0.85rem;
    cursor: pointer;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
  }

  .tab:hover {
    opacity: 0.85;
  }

  .tab.active {
    opacity: 1;
    border-bottom-color: var(--accent, #2563eb);
  }

  .plugins-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 12px;
  }

  .plugins-note {
    margin: 0;
    font-size: 0.8rem;
    opacity: 0.72;
  }

  .plugins-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .plugins-empty {
    margin: 8px 0;
    font-size: 0.85rem;
    opacity: 0.75;
    line-height: 1.45;
  }

  .plugin-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .plugin-card {
    border: 1px solid var(--border, rgba(127, 127, 127, 0.25));
    border-radius: 8px;
    padding: 10px 12px;
  }

  .plugin-card.has-error {
    border-color: rgba(220, 38, 38, 0.5);
  }

  .plugin-row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }

  .plugin-meta {
    flex: 1;
    min-width: 0;
  }

  .plugin-title {
    display: flex;
    align-items: baseline;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 0.9rem;
  }

  .plugin-ver,
  .plugin-author {
    font-size: 0.75rem;
    opacity: 0.6;
  }

  .plugin-desc {
    margin: 4px 0 0;
    font-size: 0.8rem;
    opacity: 0.75;
  }

  .plugin-err {
    margin: 6px 0 0;
    font-size: 0.78rem;
    color: var(--error, #dc2626);
  }

  .plugin-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .plugin-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.8rem;
    cursor: pointer;
  }

  .plugin-settings {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--border, rgba(127, 127, 127, 0.2));
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .setting-desc {
    font-size: 0.75rem;
    opacity: 0.65;
    margin-top: -6px;
  }

  .btn {
    border: 1px solid var(--border, rgba(127, 127, 127, 0.3));
    background: transparent;
    color: inherit;
    padding: 5px 10px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.8rem;
  }

  .btn.sm {
    padding: 3px 8px;
    font-size: 0.75rem;
  }

  .btn:hover:not(:disabled) {
    background: rgba(127, 127, 127, 0.14);
  }

  .btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .content {
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
    overflow-y: auto;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 0.85rem;
  }

  .field > span {
    opacity: 0.8;
  }

  .field small {
    opacity: 0.55;
    font-size: 0.75rem;
  }

  .field.row {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }

  .ctl {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .ctl em {
    font-style: normal;
    opacity: 0.7;
    min-width: 3ch;
    text-align: right;
  }

  input[type="text"],
  input[type="number"],
  select {
    border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
    background: transparent;
    color: inherit;
    padding: 6px 10px;
    border-radius: 8px;
    font-size: 0.85rem;
    font-family: inherit;
  }

  input[type="range"] {
    accent-color: var(--accent, #2563eb);
    width: 180px;
  }

  .check {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .check input {
    accent-color: var(--accent, #2563eb);
    width: 16px;
    height: 16px;
  }

  .rowbtns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .btn {
    border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
    background: transparent;
    color: inherit;
    padding: 7px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 0.85rem;
  }

  .btn.primary {
    background: var(--accent, #2563eb);
    border-color: var(--accent, #2563eb);
    color: #fff;
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .btn:hover:not(:disabled) {
    filter: brightness(1.08);
  }

  .note {
    margin: 0;
    font-size: 0.8rem;
    opacity: 0.75;
    line-height: 1.5;
  }

  .note.ok {
    color: var(--accent, #2563eb);
    opacity: 1;
  }

  .note.err {
    color: var(--error, #dc2626);
    opacity: 1;
  }
</style>
