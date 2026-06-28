mod commands;

use tauri::{Emitter, Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::debug_log::append_debug_log,
            commands::debug_log::get_debug_log_path,
            commands::fs::atomic_write_text,
            commands::fs::list_dir,
            commands::fs::read_text_file,
            commands::fs::resolve_path,
            commands::launch_services::set_default_markdown_handler,
            commands::launch_services::get_default_markdown_handler,
            commands::launch_services::is_default_markdown_handler,
            commands::open_files::take_pending_open_files,
        ])
        .manage(commands::open_files::PendingOpenFiles::default())
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    #[cfg(target_os = "macos")]
    if let Err(err) = commands::launch_services::register_current_app() {
        eprintln!("failed to register FullMark with Launch Services: {err}");
    }

    app.run(|app_handle, event| {
        if let RunEvent::Opened { urls } = event {
            // Convert any "Open With FullMark" file URLs into plain paths and
            // forward to the frontend. The frontend infers the workspace from
            // the parent directory if no workspace is currently open.
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();

            if !paths.is_empty() {
                commands::debug_log::append_debug_log_sync(
                    "rust.opened_event",
                    serde_json::json!({ "paths": paths.clone() }),
                );
                commands::open_files::push_pending_open_files(app_handle, &paths);
                let _ = app_handle.emit("open-files", paths);
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.set_focus();
                }
            }
        }
    });
}
