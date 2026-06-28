use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

#[tauri::command]
pub fn append_debug_log(event: String, fields: Value) -> Result<(), String> {
    append_debug_log_entry(&event, fields)
}

#[tauri::command]
pub fn get_debug_log_path() -> String {
    debug_log_path().to_string_lossy().into_owned()
}

pub fn append_debug_log_sync(event: &str, fields: Value) {
    let _ = append_debug_log_entry(event, fields);
}

pub fn text_digest(content: &str) -> Value {
    json!({
        "bytes": content.len(),
        "chars": content.chars().count(),
        "lines": content.lines().count(),
        "hash": fnv1a64_hex(content.as_bytes()),
        "preview": preview(content),
    })
}

pub fn path_metadata(path: &Path) -> Value {
    match fs::metadata(path) {
        Ok(md) => {
            let modified_ms = md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis());
            json!({
                "exists": true,
                "isFile": md.is_file(),
                "isDir": md.is_dir(),
                "size": md.len(),
                "modifiedMs": modified_ms,
            })
        }
        Err(err) => json!({
            "exists": false,
            "error": err.to_string(),
        }),
    }
}

fn append_debug_log_entry(event: &str, fields: Value) -> Result<(), String> {
    let path = debug_log_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let entry = json!({
        "tsMs": now_ms(),
        "pid": std::process::id(),
        "event": event,
        "fields": fields,
    });

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    writeln!(file, "{entry}").map_err(|e| e.to_string())
}

fn debug_log_path() -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home)
            .join("Library")
            .join("Logs")
            .join("FullMark")
            .join("fullmark-debug.log");
    }
    PathBuf::from("/tmp/fullmark-debug.log")
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default()
}

fn fnv1a64_hex(bytes: &[u8]) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn preview(content: &str) -> String {
    let collapsed = content.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(120).collect()
}
