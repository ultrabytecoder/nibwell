//! Plugin discovery, manifest validation, per-plugin storage, and the
//! `nibwell-plugin://` custom URI scheme protocol handler.

use crate::atomic;
use crate::errors::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use tauri::Manager;

/// Maximum length of a plugin ID.
const MAX_ID_LEN: usize = 64;

/// Validate a plugin ID: 1..=64 chars, starts with `[a-z0-9]`, rest `[a-z0-9_-]`.
/// Prevents path traversal and ambiguous folder names.
pub fn is_valid_plugin_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_ID_LEN {
        return false;
    }
    if !matches!(bytes[0], b'a'..=b'z' | b'0'..=b'9') {
        return false;
    }
    bytes
        .iter()
        .all(|&b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_'))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginSettingOption {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginSettingSchema {
    pub key: String,
    pub label: String,
    /// "string" | "textarea" | "number" | "boolean" | "select"
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub default: serde_json::Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<PluginSettingOption>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default = "default_main")]
    pub main: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub styles: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_app_version: Option<String>,
    #[serde(default)]
    pub settings: Vec<PluginSettingSchema>,
}

fn default_main() -> String {
    "main.js".to_string()
}

/// Discovered plugin descriptor returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub id: String,
    pub dir: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest: Option<PluginManifest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Directory containing installed plugins: `<app_config_dir>/plugins`.
pub fn plugins_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("plugins")
}

/// Directory containing persisted per-plugin data: `<app_config_dir>/plugin-data`.
pub fn plugin_data_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("plugin-data")
}

/// Path to a single plugin's JSON data file.
pub fn plugin_data_path(config_dir: &Path, id: &str) -> AppResult<PathBuf> {
    if !is_valid_plugin_id(id) {
        return Err(AppError::Plugin(format!("invalid plugin id: {id}")));
    }
    Ok(plugin_data_dir(config_dir).join(format!("{id}.json")))
}

/// Resolve a relative file path inside `<config_dir>/plugins/<id>/`, blocking
/// `..`, absolute paths, and symlinks that escape the plugin directory.
pub fn resolve_plugin_file(config_dir: &Path, id: &str, rel_path: &str) -> AppResult<PathBuf> {
    if !is_valid_plugin_id(id) {
        return Err(AppError::Plugin(format!("invalid plugin id: {id}")));
    }
    let rel = Path::new(rel_path);
    if rel.is_absolute() || rel_path.is_empty() {
        return Err(AppError::InvalidPath(format!(
            "plugin file path must be relative: {rel_path}"
        )));
    }
    for comp in rel.components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(AppError::InvalidPath(format!(
                "path traversal not allowed in plugin file: {rel_path}"
            )));
        }
    }

    let base = plugins_dir(config_dir).join(id);
    let canon_base = std::fs::canonicalize(&base)
        .map_err(|_| AppError::NotFound(format!("plugin directory not found: {id}")))?;
    let target = base.join(rel);
    let canon_target = std::fs::canonicalize(&target)
        .map_err(|_| AppError::NotFound(format!("plugin file not found: {id}/{rel_path}")))?;

    if !canon_target.starts_with(&canon_base) {
        return Err(AppError::PermissionDenied(format!(
            "plugin file escapes plugin directory: {id}/{rel_path}"
        )));
    }
    if !canon_target.is_file() {
        return Err(AppError::NotFound(format!(
            "plugin path is not a file: {id}/{rel_path}"
        )));
    }
    Ok(canon_target)
}

/// Scan `<config_dir>/plugins/` and return metadata (or parse errors) for
/// every plugin directory found. Never fails on an individual broken plugin.
pub fn discover_plugins(config_dir: &Path) -> Vec<PluginInfo> {
    let root = plugins_dir(config_dir);
    let entries = match std::fs::read_dir(&root) {
        Ok(e) => e,
        Err(_) => return Vec::new(),
    };

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(folder_name) = path.file_name().and_then(|s| s.to_str()).map(str::to_string)
        else {
            continue;
        };
        if folder_name.starts_with('.') {
            continue;
        }
        if !is_valid_plugin_id(&folder_name) {
            out.push(PluginInfo {
                id: folder_name.clone(),
                dir: path,
                manifest: None,
                error: Some(format!(
                    "Invalid plugin folder name '{folder_name}': use lowercase letters, digits, '-' or '_'."
                )),
            });
            continue;
        }

        let manifest_path = path.join("manifest.json");
        let raw = match std::fs::read_to_string(&manifest_path) {
            Ok(s) => s,
            Err(e) => {
                out.push(PluginInfo {
                    id: folder_name,
                    dir: path,
                    manifest: None,
                    error: Some(format!("Missing or unreadable manifest.json: {e}")),
                });
                continue;
            }
        };

        let manifest: PluginManifest = match serde_json::from_str(&raw) {
            Ok(m) => m,
            Err(e) => {
                out.push(PluginInfo {
                    id: folder_name,
                    dir: path,
                    manifest: None,
                    error: Some(format!("Invalid manifest.json: {e}")),
                });
                continue;
            }
        };

        if manifest.id != folder_name {
            out.push(PluginInfo {
                id: folder_name.clone(),
                dir: path,
                manifest: Some(manifest),
                error: Some(format!(
                    "Manifest id does not match folder name '{folder_name}'."
                )),
            });
            continue;
        }

        if let Err(e) = resolve_plugin_file(config_dir, &folder_name, &manifest.main) {
            out.push(PluginInfo {
                id: folder_name,
                dir: path,
                manifest: Some(manifest),
                error: Some(format!("Entry file error: {e}")),
            });
            continue;
        }

        out.push(PluginInfo {
            id: folder_name,
            dir: path,
            manifest: Some(manifest),
            error: None,
        });
    }

    out.sort_by(|a, b| {
        let a_key = a
            .manifest
            .as_ref()
            .map(|m| m.name.to_lowercase())
            .unwrap_or_else(|| a.id.clone());
        let b_key = b
            .manifest
            .as_ref()
            .map(|m| m.name.to_lowercase())
            .unwrap_or_else(|| b.id.clone());
        a_key.cmp(&b_key).then_with(|| a.id.cmp(&b.id))
    });
    out
}

/// Read persisted JSON data for a plugin (returns `{}` when missing or invalid).
pub fn read_data(config_dir: &Path, id: &str) -> AppResult<serde_json::Value> {
    let path = plugin_data_path(config_dir, id)?;
    match std::fs::read_to_string(&path) {
        Ok(raw) => Ok(serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::json!({})),
        Err(e) => Err(AppError::Io(e.to_string())),
    }
}

/// Atomically persist JSON data for a plugin.
pub fn write_data(config_dir: &Path, id: &str, data: &serde_json::Value) -> AppResult<()> {
    let path = plugin_data_path(config_dir, id)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(data).map_err(|e| AppError::Plugin(e.to_string()))?;
    let tmp = atomic::tmp_path_for(&path);
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

/// Read the optional CSS stylesheet declared in a plugin's manifest.
pub fn read_css(config_dir: &Path, id: &str) -> AppResult<Option<String>> {
    let manifest_file = resolve_plugin_file(config_dir, id, "manifest.json")?;
    let raw = std::fs::read_to_string(&manifest_file)?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|e| AppError::Plugin(e.to_string()))?;
    let Some(styles_rel) = manifest.styles.filter(|s| !s.trim().is_empty()) else {
        return Ok(None);
    };
    let css_path = resolve_plugin_file(config_dir, id, &styles_rel)?;
    let css = std::fs::read_to_string(&css_path)?;
    Ok(Some(css))
}

/// Read the JavaScript entry module declared in a plugin's manifest.
pub fn read_entry(config_dir: &Path, id: &str) -> AppResult<String> {
    let manifest_file = resolve_plugin_file(config_dir, id, "manifest.json")?;
    let raw = std::fs::read_to_string(&manifest_file)?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|e| AppError::Plugin(e.to_string()))?;
    let entry_path = resolve_plugin_file(config_dir, id, &manifest.main)?;
    let code = std::fs::read_to_string(&entry_path)?;
    Ok(code)
}

fn mime_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|s| s.to_str()) {
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Serve plugin assets over `nibwell-plugin://localhost/<id>/<rel-path>`.
pub fn protocol_handler<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let build_err = |status: u16, msg: &str| {
        tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .header("Access-Control-Allow-Origin", "*")
            .body(msg.as_bytes().to_vec())
            .unwrap()
    };

    let Ok(config_dir) = ctx.app_handle().path().app_config_dir() else {
        return build_err(500, "app config dir unavailable");
    };

    let raw_path = request.uri().path().trim_start_matches('/');
    let Some((id, rel)) = raw_path.split_once('/') else {
        return build_err(400, "invalid plugin URL");
    };

    let file_path = match resolve_plugin_file(&config_dir, id, rel) {
        Ok(p) => p,
        Err(AppError::NotFound(m)) => return build_err(404, &m),
        Err(AppError::PermissionDenied(m) | AppError::InvalidPath(m)) => return build_err(403, &m),
        Err(e) => return build_err(400, &e.to_string()),
    };

    match std::fs::read(&file_path) {
        Ok(bytes) => tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", mime_for_path(&file_path))
            .header("Cache-Control", "no-store")
            .header("Access-Control-Allow-Origin", "*")
            .body(bytes)
            .unwrap(),
        Err(e) => build_err(500, &e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_plugin_ids() {
        assert!(is_valid_plugin_id("send-to-gaimode"));
        assert!(is_valid_plugin_id("a"));
        assert!(is_valid_plugin_id("my_plugin_2"));
        assert!(!is_valid_plugin_id(""));
        assert!(!is_valid_plugin_id("../evil"));
        assert!(!is_valid_plugin_id("UpperCase"));
        assert!(!is_valid_plugin_id("-leading-dash"));
        assert!(!is_valid_plugin_id("has space"));
        assert!(!is_valid_plugin_id(&"a".repeat(65)));
    }

    #[test]
    fn discover_plugins_handles_valid_and_broken() {
        let dir = tempfile::tempdir().unwrap();
        let p_ok = plugins_dir(dir.path()).join("hello-world");
        std::fs::create_dir_all(&p_ok).unwrap();
        std::fs::write(
            p_ok.join("manifest.json"),
            r#"{"id":"hello-world","name":"Hello World","version":"1.0.0"}"#,
        )
        .unwrap();
        std::fs::write(p_ok.join("main.js"), "export default { activate() {} };").unwrap();

        let p_bad = plugins_dir(dir.path()).join("broken-plugin");
        std::fs::create_dir_all(&p_bad).unwrap();
        std::fs::write(p_bad.join("manifest.json"), "{ not json").unwrap();

        let p_mismatch = plugins_dir(dir.path()).join("wrong-id");
        std::fs::create_dir_all(&p_mismatch).unwrap();
        std::fs::write(
            p_mismatch.join("manifest.json"),
            r#"{"id":"other-id","name":"Mismatch","version":"1.0.0"}"#,
        )
        .unwrap();

        let list = discover_plugins(dir.path());
        assert_eq!(list.len(), 3);

        let ok = list.iter().find(|p| p.id == "hello-world").unwrap();
        assert!(ok.error.is_none());
        assert_eq!(ok.manifest.as_ref().unwrap().name, "Hello World");

        let bad = list.iter().find(|p| p.id == "broken-plugin").unwrap();
        assert!(bad.error.is_some());
        assert!(bad.manifest.is_none());

        let mm = list.iter().find(|p| p.id == "wrong-id").unwrap();
        assert!(mm.error.as_deref().unwrap().contains("does not match"));
    }

    #[test]
    fn resolve_plugin_file_blocks_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let p = plugins_dir(dir.path()).join("demo");
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("main.js"), "export {};").unwrap();
        std::fs::write(dir.path().join("secret.txt"), "top secret").unwrap();

        assert!(resolve_plugin_file(dir.path(), "demo", "main.js").is_ok());
        assert!(resolve_plugin_file(dir.path(), "demo", "../secret.txt").is_err());
        assert!(resolve_plugin_file(dir.path(), "demo", "/etc/passwd").is_err());
        assert!(resolve_plugin_file(dir.path(), "../demo", "main.js").is_err());
    }

    #[test]
    fn plugin_data_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let empty = read_data(dir.path(), "demo").unwrap();
        assert_eq!(empty, serde_json::json!({}));

        let payload = serde_json::json!({ "endpoint": "http://127.0.0.1:47832", "autoSend": true });
        write_data(dir.path(), "demo", &payload).unwrap();
        let back = read_data(dir.path(), "demo").unwrap();
        assert_eq!(back, payload);
    }
}
