//! Tauri IPC commands for the Nibwell plugin system.

use crate::errors::{AppError, AppResult};
use crate::plugins::{self, PluginInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

fn config_dir(app: &AppHandle) -> AppResult<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .map_err(|e| AppError::Io(e.to_string()))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHttpRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHttpResponse {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: String,
}

/// Discover all plugins installed in `<app_config_dir>/plugins`.
#[tauri::command]
pub fn list_plugins(app: AppHandle) -> AppResult<Vec<PluginInfo>> {
    let dir = config_dir(&app)?;
    Ok(plugins::discover_plugins(&dir))
}

/// Return `<app_config_dir>/plugins` (creating it if it does not exist yet).
#[tauri::command]
pub fn get_plugins_dir(app: AppHandle) -> AppResult<String> {
    let dir = plugins::plugins_dir(&config_dir(&app)?);
    std::fs::create_dir_all(&dir)?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Open `<app_config_dir>/plugins` in the OS file manager.
#[tauri::command]
pub fn open_plugins_dir(app: AppHandle) -> AppResult<()> {
    let dir = plugins::plugins_dir(&config_dir(&app)?);
    std::fs::create_dir_all(&dir)?;
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| AppError::Plugin(format!("failed to open plugins folder: {e}")))
}

/// Read persisted JSON settings/storage for a plugin.
#[tauri::command]
pub fn read_plugin_data(app: AppHandle, id: String) -> AppResult<serde_json::Value> {
    plugins::read_data(&config_dir(&app)?, &id)
}

/// Persist JSON settings/storage for a plugin.
#[tauri::command]
pub fn write_plugin_data(app: AppHandle, id: String, data: serde_json::Value) -> AppResult<()> {
    plugins::write_data(&config_dir(&app)?, &id, &data)
}

/// Read the optional CSS stylesheet declared in a plugin's manifest.
#[tauri::command]
pub fn read_plugin_css(app: AppHandle, id: String) -> AppResult<Option<String>> {
    plugins::read_css(&config_dir(&app)?, &id)
}

/// Read the JavaScript entry module declared in a plugin's manifest.
#[tauri::command]
pub fn read_plugin_entry(app: AppHandle, id: String) -> AppResult<String> {
    plugins::read_entry(&config_dir(&app)?, &id)
}

/// Execute an HTTP request on behalf of a plugin (bypasses WebView CORS/CSP).
#[tauri::command]
pub async fn plugin_http_request(req: PluginHttpRequest) -> AppResult<PluginHttpResponse> {
    let url = req.url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::Plugin(
            "only http:// and https:// URLs are allowed".into(),
        ));
    }

    let method = match req.method.to_ascii_uppercase().as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "PATCH" => reqwest::Method::PATCH,
        "DELETE" => reqwest::Method::DELETE,
        other => {
            return Err(AppError::Plugin(format!(
                "unsupported HTTP method: {other}"
            )));
        }
    };

    let timeout_ms = req.timeout_ms.unwrap_or(10_000).clamp(100, 30_000);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| AppError::Plugin(e.to_string()))?;

    let mut builder = client.request(method, url);
    for (k, v) in &req.headers {
        builder = builder.header(k.as_str(), v.as_str());
    }
    if let Some(body) = req.body {
        builder = builder.body(body);
    }

    let resp = builder
        .send()
        .await
        .map_err(|e| AppError::Plugin(format!("HTTP request failed: {e}")))?;

    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let mut headers = HashMap::new();
    for (k, v) in resp.headers() {
        if let Ok(val) = v.to_str() {
            headers.insert(k.as_str().to_lowercase(), val.to_string());
        }
    }
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::Plugin(format!("failed to read HTTP response body: {e}")))?;

    Ok(PluginHttpResponse {
        status,
        ok,
        headers,
        body,
    })
}
