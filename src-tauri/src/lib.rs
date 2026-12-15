mod atomic;
pub mod commands;
mod config;
mod errors;
mod mermaid;
pub mod plugins;
pub mod search;
mod state;
mod tree;
mod types;
mod watcher;

use state::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("nibwell-plugin", plugins::protocol_handler)
        .manage(AppState::new())
        .manage(mermaid::MermaidPreviewState::default())
        .manage(mermaid::MermaidEditState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&["mermaid-view", "mermaid-edit"])
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .on_window_event(|window, event| {
            // The full-screen mermaid preview is a transient child window:
            // when the main window closes, destroy it too (a lingering
            // child would keep the app alive after "main" is gone).
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
                )
            {
                // Both children are transient: destroy them all when the main
                // window closes — a lingering child would keep the app alive
                // after "main" is gone.
                for label in ["mermaid-view", "mermaid-edit"] {
                    if let Some(child) = window.app_handle().get_webview_window(label) {
                        let _ = child.destroy();
                    }
                }
            }
        })
        .setup(|app| {
            // Apply the configured log level (from settings.json) now that the
            // path resolver is available.
            if let Ok(dir) = app.path().app_config_dir() {
                let settings = config::load(&dir);
                log::set_max_level(commands::settings::level_filter(&settings.log_level));
            }
            // Initialize the search index in the background (index
            // open/create/repair + indexer thread + initial scan). Nothing
            // here may block app startup; a failure is logged and search
            // reports "not initialized" until it works.
            search::init_search_background(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::fs::list_dir,
            commands::fs::fs_roots,
            commands::fs::home_dir,
            commands::fs::file_exists,
            commands::fs::watch_dir,
            commands::fs::unwatch_dir,
            commands::fs::write_file,
            commands::fs::create_file,
            commands::fs::create_dir,
            commands::fs::rename_node,
            commands::fs::delete_node,
            commands::fs::get_file_hash,
            commands::file::read_file,
            commands::file::read_file_bytes,
            commands::file::save_image,
            commands::file::save_clipboard_image,
            commands::file::resolve_image_path,
            commands::settings::get_settings,
            commands::settings::set_settings,
            commands::settings::check_for_updates,
            commands::terminal::open_console,
            commands::search::search_query,
            commands::search::search_status,
            commands::search::search_reindex,
            commands::search::search_start_indexing,
            mermaid::set_mermaid_preview,
            mermaid::get_mermaid_preview,
            mermaid::set_mermaid_edit,
            mermaid::get_mermaid_edit,
            commands::plugins::list_plugins,
            commands::plugins::get_plugins_dir,
            commands::plugins::open_plugins_dir,
            commands::plugins::read_plugin_data,
            commands::plugins::write_plugin_data,
            commands::plugins::read_plugin_css,
            commands::plugins::read_plugin_entry,
            commands::plugins::plugin_http_request
        ])
        .build(tauri::generate_context!())
        .map(|app| {
            app.run(|app_handle, event| {
                if let tauri::RunEvent::Exit = event {
                    // Stop the indexer (commit + join with a timeout) so a
                    // stuck file read cannot hang the shutdown.
                    search::shutdown_search(app_handle);
                }
            });
        })
        .expect("error while running Nibwell");
}
