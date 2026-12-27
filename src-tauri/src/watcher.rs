use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

/// 递归监听目录变化，120ms 防抖后向前端发送 data-changed 事件
pub fn start_watcher(app: AppHandle, dirs: Vec<PathBuf>) -> Option<RecommendedWatcher> {
    for dir in &dirs {
        let _ = std::fs::create_dir_all(dir);
    }
    let (tx, rx) = mpsc::channel::<()>();
    let mut watcher = notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
        if res.is_ok() {
            let _ = tx.send(());
        }
    })
    .ok()?;
    for dir in &dirs {
        let _ = watcher.watch(dir, RecursiveMode::Recursive);
    }
    std::thread::spawn(move || {
        loop {
            if rx.recv().is_err() {
                break;
            }
            loop {
                match rx.recv_timeout(Duration::from_millis(120)) {
                    Ok(_) => continue,
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            let _ = app.emit("data-changed", ());
        }
    });
    Some(watcher)
}
