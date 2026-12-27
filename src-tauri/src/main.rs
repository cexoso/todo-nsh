#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod gitee;
mod markdown;
mod print;
mod secure;
mod storage;
mod sync;
mod watcher;

use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Listener, Manager, State};

use storage::{migrate_legacy_data, Item, Storage};

struct AppState {
    storage: Storage,
    data_dir: PathBuf,
    sync_config_path: PathBuf,
    sync_state_path: PathBuf,
    #[allow(dead_code)]
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

#[tauri::command]
fn list_todos(state: State<'_, AppState>) -> Result<Vec<Item>, String> {
    state.storage.list_todos()
}

#[tauri::command]
fn list_done(state: State<'_, AppState>) -> Result<Vec<Item>, String> {
    state.storage.list_done()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DroppedFile {
    name: String,
    content: String,
}

#[tauri::command]
fn read_dropped_file(path: String) -> Result<DroppedFile, String> {
    let full = PathBuf::from(path.trim());
    let name = full
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = full
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    if ext != ".md" && ext != ".txt" {
        return Err("仅支持导入 .md 或 .txt 文件".to_string());
    }
    if !full.is_file() {
        return Err("文件不存在".to_string());
    }
    let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
    let content = String::from_utf8_lossy(&bytes).to_string();
    Ok(DroppedFile { name, content })
}

#[tauri::command]
fn create_todo(state: State<'_, AppState>, content: String) -> Result<Item, String> {
    state.storage.create_todo(&content)
}

#[tauri::command]
fn import_todo(state: State<'_, AppState>, name: String, content: String) -> Result<Item, String> {
    state.storage.import_todo(&name, &content)
}

#[tauri::command]
fn read_todo(state: State<'_, AppState>, rel_path: String) -> Result<String, String> {
    state.storage.read_todo(&rel_path)
}

#[tauri::command]
fn write_todo(
    state: State<'_, AppState>,
    rel_path: String,
    content: String,
) -> Result<Item, String> {
    state.storage.write_todo(&rel_path, &content)
}

#[tauri::command]
fn set_priority(state: State<'_, AppState>, rel_path: String, priority: i64) -> Result<Item, String> {
    state.storage.set_priority(&rel_path, priority)
}

#[tauri::command]
fn complete_todo(state: State<'_, AppState>, rel_path: String) -> Result<Item, String> {
    state.storage.complete_todo(&rel_path, None)
}

#[tauri::command]
fn redo_todo(state: State<'_, AppState>, rel_path: String) -> Result<Item, String> {
    state.storage.redo_todo(&rel_path)
}

#[tauri::command]
fn delete_todo(state: State<'_, AppState>, rel_path: String) -> Result<bool, String> {
    state.storage.delete_todo(&rel_path)
}

#[tauri::command]
fn rename_todo(
    state: State<'_, AppState>,
    rel_path: String,
    new_name: String,
) -> Result<Item, String> {
    state.storage.rename_todo(&rel_path, &new_name)
}

#[tauri::command]
fn open_data_dir(state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.data_dir.clone();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开数据目录失败：{}", e))?;
    }
    #[cfg(not(windows))]
    {
        let _ = &dir;
    }
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn get_printers() -> Vec<print::PrinterInfo> {
    print::list_printers()
}

#[tauri::command]
fn print_detail(options: print::PrintOptions) -> Result<print::PrintResult, String> {
    print::print_markdown(&options)
}

#[tauri::command]
fn get_sync_config(state: State<'_, AppState>) -> Value {
    sync::editable_config(sync::load_config(&state.sync_config_path).as_ref())
}

#[tauri::command]
fn save_sync_config(state: State<'_, AppState>, config: Value) -> Result<Value, String> {
    let existing = sync::load_config(&state.sync_config_path).unwrap_or_default();
    let mut merged = config.clone();
    let token = merged
        .get("access_token")
        .or_else(|| merged.get("accessToken"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if token.is_empty() && !existing.access_token.is_empty() {
        merged["access_token"] = json!(existing.access_token);
    }
    sync::save_config(&state.sync_config_path, &merged)
}

#[tauri::command]
fn sync_info(state: State<'_, AppState>) -> Value {
    match sync::load_config(&state.sync_config_path) {
        Some(cfg) => {
            let resolved = sync::resolve_gitee(&cfg);
            if resolved.owner.is_empty() || resolved.repo.is_empty() || resolved.token.is_empty() {
                json!({ "state": "unconfigured" })
            } else {
                json!({ "state": "ready", "config": sync::public_config(&cfg) })
            }
        }
        None => json!({ "state": "unconfigured" }),
    }
}

#[tauri::command]
async fn sync_data(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let data_dir = state.data_dir.clone();
    let state_path = state.sync_state_path.clone();
    let config = sync::load_config(&state.sync_config_path);
    let app_for_emit = app.clone();
    let result = sync::run_sync(
        &data_dir,
        config.as_ref(),
        &state_path,
        move |progress| {
            let _ = app_for_emit.emit("sync-progress", progress);
        },
    );
    Ok(result)
}

fn current_exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

fn main() {
    let app_dir = current_exe_dir();
    let data_dir = match std::env::var("TODO_LIST_DATA_DIR") {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v.trim()),
        _ => migrate_legacy_data(&app_dir),
    };
    let storage = Storage::new(&data_dir);

    tauri::Builder::default()
        .setup(move |app| {
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| data_dir.clone());
            let _ = std::fs::create_dir_all(&app_data);
            let watcher = watcher::start_watcher(
                app.handle().clone(),
                vec![data_dir.join("todo"), data_dir.join("done")],
            );
            app.manage(AppState {
                storage: storage.clone(),
                data_dir: data_dir.clone(),
                sync_config_path: app_data.join("sync-config.enc"),
                sync_state_path: app_data.join("sync-state.json"),
                watcher: Mutex::new(watcher),
            });

            // 前端完成首次渲染后再显示窗口，避免空白界面
            let handle = app.handle().clone();
            let fallback_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                let win_handle = handle.clone();
                let _unlisten = handle.listen("ui-ready", move |_event| {
                    if let Some(win) = win_handle.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                });
                std::future::pending::<()>().await;
            });
            // 兜底：若事件未送达，12 秒后强制显示窗口
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(12));
                if let Some(win) = fallback_handle.get_webview_window("main") {
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_todos,
            list_done,
            create_todo,
            read_dropped_file,
            import_todo,
            read_todo,
            write_todo,
            set_priority,
            complete_todo,
            redo_todo,
            delete_todo,
            rename_todo,
            open_data_dir,
            get_printers,
            print_detail,
            get_sync_config,
            save_sync_config,
            sync_info,
            sync_data,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
