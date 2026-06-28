use std::sync::Mutex;

use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct PendingOpenFiles(Mutex<Vec<String>>);

pub fn push_pending_open_files(app_handle: &AppHandle, paths: &[String]) {
    let state = app_handle.state::<PendingOpenFiles>();
    let mut pending = state
        .0
        .lock()
        .expect("pending open files mutex was poisoned");
    pending.extend(paths.iter().cloned());
}

#[tauri::command]
pub fn take_pending_open_files(state: State<PendingOpenFiles>) -> Vec<String> {
    let mut pending = state
        .0
        .lock()
        .expect("pending open files mutex was poisoned");
    std::mem::take(&mut *pending)
}
