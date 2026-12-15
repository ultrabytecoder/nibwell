//! Application settings: model, defaults, and persistence.
//!
//! Settings live in `settings.json` inside the OS app-config directory.
//! Loading is a plain filesystem read (no Tauri handle required) so the
//! startup code can apply the log level before the app is built.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Known theme values.
const THEMES: [&str; 3] = ["light", "dark", "system"];
/// Known log levels.
const LOG_LEVELS: [&str; 5] = ["error", "warn", "info", "debug", "trace"];

/// Application settings (serialized to `settings.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// "light" | "dark" | "system".
    pub theme: String,
    /// Editor font family (CSS value).
    pub font_family: String,
    /// Editor font size in px.
    pub font_size: u32,
    /// Tab stop width in spaces.
    pub tab_size: u32,
    /// Autosave debounce in milliseconds.
    pub autosave_interval_ms: u64,
    /// Show dotfiles in the tree.
    pub show_hidden_files: bool,
    /// Use polling instead of native FS events (for network drives).
    pub watch_polling: bool,
    /// Poll interval in milliseconds (only used when `watch_polling`).
    pub watch_poll_interval_ms: u64,
    /// Files above this size (KB) open in plain code mode.
    pub large_file_threshold_kb: u32,
    /// Enable the KaTeX math nodes.
    pub enable_math: bool,
    /// Enable footnote nodes.
    pub enable_footnotes: bool,
    /// Silently check for updates on startup.
    pub auto_update: bool,
    /// "error" | "warn" | "info" | "debug" | "trace".
    pub log_level: String,
    /// UI locale.
    pub language: String,
    /// Enable the global search index (whole-disk .md/.txt search).
    pub search_enabled: bool,
    /// Maximum file size (KB) to index for search.
    pub search_max_file_size_kb: u32,
    /// Rescan interval in minutes for the search index.
    pub search_rescan_interval_min: u32,
    /// Include hidden (dot-) directories in the search index.
    pub search_include_hidden: bool,
    /// Additional directory names to exclude from the search index.
    pub search_exclude_dirs: Vec<String>,
    /// IDs of user-enabled plugins (local-trust opt-in).
    pub enabled_plugins: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            font_family: "ui-sans-serif, system-ui, sans-serif".into(),
            font_size: 15,
            tab_size: 4,
            autosave_interval_ms: 1500,
            show_hidden_files: false,
            watch_polling: false,
            watch_poll_interval_ms: 2000,
            large_file_threshold_kb: 1024,
            enable_math: true,
            enable_footnotes: true,
            auto_update: true,
            log_level: "info".into(),
            language: "en".into(),
            search_enabled: true,
            search_max_file_size_kb: 512,
            search_rescan_interval_min: 30,
            search_include_hidden: false,
            search_exclude_dirs: Vec::new(),
            enabled_plugins: Vec::new(),
        }
    }
}

impl Settings {
    /// Clamp / fall back individual values to sane defaults.
    pub fn sanitize(mut self) -> Self {
        if !THEMES.contains(&self.theme.as_str()) {
            self.theme = "system".into();
        }
        if !LOG_LEVELS.contains(&self.log_level.as_str()) {
            self.log_level = "info".into();
        }
        if !(8..=32).contains(&self.font_size) {
            self.font_size = 15;
        }
        if !(1..=8).contains(&self.tab_size) {
            self.tab_size = 4;
        }
        if !(100..=60_000).contains(&self.autosave_interval_ms) {
            self.autosave_interval_ms = 1500;
        }
        if !(200..=60_000).contains(&self.watch_poll_interval_ms) {
            self.watch_poll_interval_ms = 2000;
        }
        if self.large_file_threshold_kb == 0 {
            self.large_file_threshold_kb = 1024;
        }
        if self.font_family.trim().is_empty() {
            self.font_family = "ui-sans-serif, system-ui, sans-serif".into();
        }
        if self.language.trim().is_empty() {
            self.language = "en".into();
        }
        if self.search_max_file_size_kb == 0 || self.search_max_file_size_kb > 10_240 {
            self.search_max_file_size_kb = 512;
        }
        if self.search_rescan_interval_min < 5 || self.search_rescan_interval_min > 1440 {
            self.search_rescan_interval_min = 30;
        }
        // Normalize exclude dirs: trim, lowercase, drop empties, dedup, sort.
        self.search_exclude_dirs = self
            .search_exclude_dirs
            .iter()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .collect::<std::collections::HashSet<_>>()
            .into_iter()
            .collect();
        self.search_exclude_dirs.sort();
        // Normalize enabled plugins: trim, keep valid IDs only, dedup, sort.
        self.enabled_plugins = self
            .enabled_plugins
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| crate::plugins::is_valid_plugin_id(s))
            .collect::<std::collections::HashSet<_>>()
            .into_iter()
            .collect();
        self.enabled_plugins.sort();
        self
    }
}

/// Polling settings for the filesystem watcher: `(enabled, interval_ms)`.
pub fn poll_config(config_dir: &Path) -> (bool, u64) {
    let s = load(config_dir);
    (s.watch_polling, s.watch_poll_interval_ms)
}

/// Path of the settings file inside the app-config directory.
pub fn settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

/// Load settings from `config_dir/settings.json`.
/// Missing file or invalid JSON → defaults (a parse error never blocks startup).
pub fn load(config_dir: &Path) -> Settings {
    let path = settings_path(config_dir);
    match std::fs::read_to_string(path) {
        Ok(json) => serde_json::from_str(&json)
            .map(|s: Settings| s.sanitize())
            .unwrap_or_default(),
        Err(_) => Settings::default(),
    }
}

/// Persist settings to `config_dir/settings.json` (creates the dir if needed).
pub fn save(config_dir: &Path, settings: &Settings) -> std::io::Result<()> {
    if !config_dir.exists() {
        std::fs::create_dir_all(config_dir)?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(std::io::Error::other)?;
    // Atomic-ish write: temp file + rename.
    let path = settings_path(config_dir);
    let tmp = config_dir.join("settings.json.tmp");
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_sane() {
        let s = Settings::default();
        assert_eq!(s.theme, "system");
        assert_eq!(s.font_size, 15);
        assert_eq!(s.tab_size, 4);
        assert_eq!(s.autosave_interval_ms, 1500);
        assert!(!s.show_hidden_files);
        assert!(s.enable_math);
        assert!(s.enable_footnotes);
        assert!(s.auto_update);
        assert_eq!(s.log_level, "info");
        assert_eq!(s.language, "en");
        assert!(s.search_enabled);
        assert_eq!(s.search_max_file_size_kb, 512);
        assert_eq!(s.search_rescan_interval_min, 30);
        assert!(!s.search_include_hidden);
        assert!(s.search_exclude_dirs.is_empty());
    }

    #[test]
    fn serde_roundtrip_preserves_values() {
        let s = Settings {
            theme: "dark".into(),
            font_size: 18,
            show_hidden_files: true,
            log_level: "debug".into(),
            ..Settings::default()
        };
        let json = serde_json::to_string(&s).unwrap();
        let back: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.theme, "dark");
        assert_eq!(back.font_size, 18);
        assert!(back.show_hidden_files);
        assert_eq!(back.log_level, "debug");
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        // Partial JSON: unset fields take their defaults (#[serde(default)]).
        let s: Settings = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(s.theme, "dark");
        assert_eq!(s.font_size, 15);
        assert!(s.enable_math);
    }

    #[test]
    fn invalid_enums_fall_back() {
        let s: Settings =
            serde_json::from_str(r#"{"theme":"neon","log_level":"verbose"}"#).unwrap();
        let s = s.sanitize();
        assert_eq!(s.theme, "system");
        assert_eq!(s.log_level, "info");
    }

    #[test]
    fn out_of_range_numbers_clamp() {
        let s: Settings = serde_json::from_str(
            r#"{"fontSize":2,"tabSize":99,"autosaveIntervalMs":5,"largeFileThresholdKb":0}"#,
        )
        .unwrap();
        let s = s.sanitize();
        assert_eq!(s.font_size, 15);
        assert_eq!(s.tab_size, 4);
        assert_eq!(s.autosave_interval_ms, 1500);
        assert_eq!(s.large_file_threshold_kb, 1024);
    }

    #[test]
    fn load_missing_dir_gives_defaults() {
        let s = load(Path::new("/nonexistent-nibwell-config-dir"));
        assert_eq!(s, Settings::default());
    }

    #[test]
    fn search_settings_serde_roundtrip() {
        let s = Settings {
            search_enabled: false,
            search_max_file_size_kb: 256,
            search_rescan_interval_min: 15,
            search_include_hidden: true,
            search_exclude_dirs: vec!["Games".into(), "tmp".into()],
            ..Settings::default()
        };
        let json = serde_json::to_string(&s).unwrap();
        let back: Settings = serde_json::from_str(&json).unwrap();
        assert!(!back.search_enabled);
        assert_eq!(back.search_max_file_size_kb, 256);
        assert_eq!(back.search_rescan_interval_min, 15);
        assert!(back.search_include_hidden);
        assert_eq!(
            back.search_exclude_dirs,
            vec!["Games".to_string(), "tmp".to_string()]
        );
    }

    #[test]
    fn search_settings_sanitize_clamps() {
        let s: Settings =
            serde_json::from_str(r#"{"searchMaxFileSizeKb":0,"searchRescanIntervalMin":1}"#)
                .unwrap();
        let s = s.sanitize();
        assert_eq!(s.search_max_file_size_kb, 512);
        assert_eq!(s.search_rescan_interval_min, 30);

        let s: Settings =
            serde_json::from_str(r#"{"searchMaxFileSizeKb":99999,"searchRescanIntervalMin":9999}"#)
                .unwrap();
        let s = s.sanitize();
        assert_eq!(s.search_max_file_size_kb, 512);
        assert_eq!(s.search_rescan_interval_min, 30);
    }

    #[test]
    fn search_exclude_dirs_normalized() {
        let s: Settings =
            serde_json::from_str(r#"{"searchExcludeDirs":["  Games  ","","games","Tmp"]}"#)
                .unwrap();
        let s = s.sanitize();
        assert_eq!(s.search_exclude_dirs, vec!["games", "tmp"]);
    }

    #[test]
    fn save_then_load_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let s = Settings {
            theme: "light".into(),
            font_family: "Georgia".into(),
            ..Settings::default()
        };
        save(dir.path(), &s).unwrap();

        let loaded = load(dir.path());
        assert_eq!(loaded.theme, "light");
        assert_eq!(loaded.font_family, "Georgia");
        // The temp file must not linger.
        assert!(!dir.path().join("settings.json.tmp").exists());
    }

    #[test]
    fn load_invalid_json_gives_defaults() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"), "{not json").unwrap();
        let s = load(dir.path());
        assert_eq!(s, Settings::default());
    }
}
