//! Settings commands: load/persist and update checks.

use crate::config::{self, Settings};
use crate::errors::{AppError, AppResult};
use crate::state::AppState;
use log::LevelFilter;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::UpdaterExt;

/// Map a settings log level string to a `log` filter (unknown → Info).
pub fn level_filter(level: &str) -> LevelFilter {
    match level {
        "error" => LevelFilter::Error,
        "warn" => LevelFilter::Warn,
        "info" => LevelFilter::Info,
        "debug" => LevelFilter::Debug,
        "trace" => LevelFilter::Trace,
        _ => LevelFilter::Info,
    }
}

/// Serialize-friendly update announcement.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

/// The app-config directory for the running app.
fn config_dir(app: &AppHandle) -> AppResult<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .map_err(|e| AppError::Io(e.to_string()))
}

/// Current settings (defaults when the file is missing or corrupt).
#[tauri::command]
pub fn get_settings(app: AppHandle) -> AppResult<Settings> {
    Ok(config::load(&config_dir(&app)?))
}

/// Persist settings (sanitized values only — the frontend sends the full
/// struct; unknown/extra keys are dropped by serde).
#[tauri::command]
pub fn set_settings(
    app: AppHandle,
    settings: Settings,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let settings = settings.sanitize();
    let dir = config_dir(&app)?;
    let old = config::load(&dir);
    config::save(&dir, &settings).map_err(|e| AppError::Io(e.to_string()))?;
    // Apply the log level immediately.
    log::set_max_level(level_filter(&settings.log_level));
    // Re-enabling search kicks off an immediate scan (the periodic timer
    // alone would leave the panel stale for up to one interval).
    if !old.search_enabled
        && settings.search_enabled
        && let Some(h) = state.search.lock().as_ref()
    {
        let _ = h.cmd_tx.send(crate::search::IndexerCommand::StartScan);
    }
    // If the watcher backend changed, rebuild it (preserving watched dirs).
    let poll_changed = (old.watch_polling, old.watch_poll_interval_ms)
        != (settings.watch_polling, settings.watch_poll_interval_ms);
    if poll_changed {
        let watched: Vec<std::path::PathBuf> = state.watched.lock().iter().cloned().collect();
        let mut guard = state.watcher.lock();
        crate::watcher::rebuild_if_changed(
            &mut guard,
            &watched,
            app.clone(),
            settings.watch_polling,
            settings.watch_poll_interval_ms,
        )
        .map_err(|e| AppError::Watch(e.to_string()))?;
    }
    Ok(())
}

/// Check the update endpoint for a newer release.
/// `None` when no update is available; errors surface as `AppError`.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> AppResult<Option<UpdateInfo>> {
    let updater = app.updater().map_err(|e| AppError::Update(e.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|e| AppError::Update(e.to_string()))?;
    Ok(update.map(|u| UpdateInfo {
        version: u.version,
        notes: u.body,
        date: u.date.map(|d| {
            let dt = d.date();
            format!("{:04}-{:02}-{:02}", dt.year(), dt.month(), dt.day())
        }),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::time::Duration;
    use tauri_plugin_updater::UpdaterExt;

    #[test]
    fn level_filter_maps_known_levels() {
        assert_eq!(level_filter("error"), LevelFilter::Error);
        assert_eq!(level_filter("warn"), LevelFilter::Warn);
        assert_eq!(level_filter("info"), LevelFilter::Info);
        assert_eq!(level_filter("debug"), LevelFilter::Debug);
        assert_eq!(level_filter("trace"), LevelFilter::Trace);
    }

    #[test]
    fn level_filter_unknown_is_info() {
        assert_eq!(level_filter("verbose"), LevelFilter::Info);
        assert_eq!(level_filter(""), LevelFilter::Info);
    }

    #[test]
    fn settings_sanitize_applies_on_set() {
        let s = Settings {
            theme: "neon".into(),
            ..Settings::default()
        };
        let s = s.sanitize();
        assert_eq!(s.theme, "system");
    }

    // --- updater: mock-endpoint tests -------------------------------------
    //
    // A single-connection local HTTP server serves the static update
    // manifest (the same shape tauri-action publishes as `latest.json` on
    // GitHub releases). The updater is built from the real app context
    // (so the configured pubkey is exercised) with the endpoint overridden
    // to the local server and a fixed target.

    /// Serve one `(status, body)` HTTP response, then exit.
    fn mock_update_server(status: u16, body: &str) -> std::net::SocketAddr {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let body = body.to_string();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 4096];
                loop {
                    match stream.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if std::str::from_utf8(&buf[..n])
                                .map(|s| s.contains("\r\n\r\n"))
                                .unwrap_or(false)
                            {
                                break;
                            }
                        }
                    }
                }
                let reason = if status == 200 { "OK" } else { "Not Found" };
                let resp = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });
        addr
    }

    fn manifest(version: &str) -> String {
        // The download URL is only used at install time (never at check),
        // so a fixed placeholder is fine here.
        format!(
            r#"{{"version":"{version}","notes":"mock release","pub_date":"2025-01-01T00:00:00Z","platforms":{{"mock-target":{{"url":"http://127.0.0.1:1/pkg.tar.gz","signature":"ZHVtbXk="}}}}}}"#
        )
    }

    /// Mock app with the updater plugin, built from the real app context
    /// (pubkey etc. come from `tauri.conf.json`).
    fn mock_app_with_updater() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(tauri::generate_context!())
            .unwrap()
    }

    /// Run the updater check against the local mock endpoint.
    async fn check_against(
        addr: std::net::SocketAddr,
        app: &tauri::App<tauri::test::MockRuntime>,
    ) -> Result<Option<tauri_plugin_updater::Update>, String> {
        let updater = app
            .handle()
            .updater_builder()
            .target("mock-target")
            .timeout(Duration::from_secs(10))
            .no_proxy()
            .endpoints(vec![format!("http://{addr}/update").parse().unwrap()])
            .unwrap()
            .build()
            .unwrap();
        updater.check().await.map_err(|e| e.to_string())
    }

    /// Extract the announced update or fail (Update is not Debug).
    fn expect_update(
        res: Result<Option<tauri_plugin_updater::Update>, String>,
    ) -> tauri_plugin_updater::Update {
        match res {
            Ok(Some(u)) => u,
            Ok(None) => panic!("expected an update, got none"),
            Err(e) => panic!("unexpected check error: {e}"),
        }
    }

    #[tokio::test]
    async fn check_finds_newer_release_from_mock_endpoint() {
        let addr = mock_update_server(200, &manifest("0.2.0"));
        let app = mock_app_with_updater();
        let update = expect_update(check_against(addr, &app).await);
        assert_eq!(update.version, "0.2.0");
        assert_eq!(update.body.as_deref(), Some("mock release"));
        assert!(update.date.is_some());
    }

    #[tokio::test]
    async fn check_returns_none_when_version_not_newer() {
        // Current app version is 0.1.0 (tauri.conf.json); an equal version
        // is not an update.
        let addr = mock_update_server(200, &manifest("0.1.0"));
        let app = mock_app_with_updater();
        let res = check_against(addr, &app).await;
        assert!(matches!(res, Ok(None)), "expected no update");
    }

    #[tokio::test]
    async fn check_errors_on_missing_manifest() {
        // 404: no manifest found at the endpoint.
        let addr = mock_update_server(404, "");
        let app = mock_app_with_updater();
        let res = check_against(addr, &app).await;
        assert!(res.is_err(), "expected a check error");
    }
}
