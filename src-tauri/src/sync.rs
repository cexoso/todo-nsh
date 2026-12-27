use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use chrono::Local;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};

use crate::gitee::{self, Resolved};
use crate::secure;
use crate::storage::normalize_newlines;

#[derive(Clone, Debug, Default)]
pub struct Config {
    pub remote: String,
    pub branch: String,
    pub remote_path: String,
    pub access_token: String,
}

fn json_str(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
            return s.trim().to_string();
        }
    }
    String::new()
}

pub fn load_config(path: &Path) -> Option<Config> {
    let value = secure::load_encrypted(path)?;
    Some(Config {
        remote: json_str(&value, &["remote"]),
        branch: json_str(&value, &["branch"]),
        remote_path: json_str(&value, &["remotePath", "remote_path"]),
        access_token: json_str(&value, &["access_token", "accessToken"]),
    })
}

pub fn public_config(config: &Config) -> Value {
    json!({
        "remote": config.remote,
        "branch": config.branch,
        "remote_path": config.remote_path,
        "has_token": !config.access_token.is_empty(),
    })
}

pub fn editable_config(config: Option<&Config>) -> Value {
    match config {
        None => json!({ "configured": false }),
        Some(c) => json!({
            "configured": true,
            "remote": c.remote,
            "branch": c.branch,
            "remote_path": c.remote_path,
            "has_token": !c.access_token.is_empty(),
            "access_token": c.access_token,
        }),
    }
}

pub fn resolve_gitee(config: &Config) -> Resolved {
    let parsed = gitee::parse_gitee_remote(&config.remote);
    let (owner, repo, embedded) = match parsed {
        Some((o, r, t)) => (o, r, t),
        None => (String::new(), String::new(), String::new()),
    };
    let token = if !embedded.is_empty() {
        embedded
    } else {
        config.access_token.clone()
    };
    Resolved {
        owner,
        repo,
        branch: if config.branch.is_empty() {
            "master".to_string()
        } else {
            config.branch.clone()
        },
        token,
    }
}

pub fn save_config(path: &Path, input: &Value) -> Result<Value, String> {
    let remote = json_str(input, &["remote"]);
    let branch_raw = json_str(input, &["branch"]);
    let remote_path = json_str(input, &["remotePath", "remote_path"])
        .trim_matches('/')
        .to_string();
    let access_token = json_str(input, &["access_token", "accessToken"]);
    let parsed = gitee::parse_gitee_remote(&remote);
    if parsed.is_none() {
        return Err("请填写有效的 Gitee git remote 地址".to_string());
    }
    let embedded_token = parsed.map(|(_, _, t)| t).unwrap_or_default();
    if embedded_token.is_empty() && access_token.is_empty() {
        return Err("请填写 Gitee 私人令牌".to_string());
    }
    let config = Config {
        remote,
        branch: if branch_raw.is_empty() {
            "master".to_string()
        } else {
            branch_raw
        },
        remote_path,
        access_token,
    };
    let stored = json!({
        "remote": config.remote,
        "branch": config.branch,
        "remote_path": config.remote_path,
        "access_token": config.access_token,
    });
    secure::save_encrypted(path, &stored)?;
    Ok(public_config(&config))
}

pub fn blob_sha(content: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(format!("blob {}\0", content.len()).as_bytes());
    hasher.update(content.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn scan_local(root: &Path) -> BTreeMap<String, String> {
    let mut files = BTreeMap::new();
    if !root.exists() {
        return files;
    }
    fn walk(dir: &Path, prefix: &str, files: &mut BTreeMap<String, String>) {
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name == ".git" {
                continue;
            }
            let full = entry.path();
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{}/{}", prefix, name)
            };
            if full.is_dir() {
                walk(&full, &rel, files);
            } else if full.is_file() {
                let bytes = fs::read(&full).unwrap_or_default();
                let text = String::from_utf8_lossy(&bytes).to_string();
                files.insert(rel, normalize_newlines(&text));
            }
        }
    }
    walk(root, "", &mut files);
    files
}

#[derive(Debug, Clone, PartialEq)]
pub enum ActionKind {
    Download,
    DeleteLocal,
    Upload,
    DeleteRemote,
    Conflict,
}

#[derive(Debug, Clone)]
pub struct Action {
    pub kind: ActionKind,
    pub path: String,
    pub remote_sha: Option<String>,
}

pub fn plan_sync(
    local: &BTreeMap<String, String>,
    remote: &BTreeMap<String, String>,
    base: &BTreeMap<String, String>,
) -> Vec<Action> {
    let mut paths: BTreeSet<String> = BTreeSet::new();
    paths.extend(local.keys().cloned());
    paths.extend(remote.keys().cloned());
    paths.extend(base.keys().cloned());
    let mut actions = Vec::new();
    for rel in paths {
        let l = local.get(&rel).cloned();
        let r = remote.get(&rel).cloned();
        let b = base.get(&rel).cloned();
        if l == r {
            continue;
        }
        if l == b {
            match r {
                Some(sha) => actions.push(Action {
                    kind: ActionKind::Download,
                    path: rel,
                    remote_sha: Some(sha),
                }),
                None => actions.push(Action {
                    kind: ActionKind::DeleteLocal,
                    path: rel,
                    remote_sha: None,
                }),
            }
        } else if r == b {
            match l {
                Some(_) => actions.push(Action {
                    kind: ActionKind::Upload,
                    path: rel,
                    remote_sha: r.clone(),
                }),
                None => actions.push(Action {
                    kind: ActionKind::DeleteRemote,
                    path: rel,
                    remote_sha: b.clone(),
                }),
            }
        } else {
            actions.push(Action {
                kind: ActionKind::Conflict,
                path: rel,
                remote_sha: r.clone(),
            });
        }
    }
    actions
}

#[derive(Debug, Clone)]
struct DiffOp {
    equal: bool,
    a_start: usize,
    a_end: usize,
    b_start: usize,
    b_end: usize,
}

fn diff_ops(a: &[String], b: &[String]) -> Vec<DiffOp> {
    let n = a.len();
    let m = b.len();
    if n.saturating_mul(m) > 4_000_000 {
        return vec![DiffOp {
            equal: false,
            a_start: 0,
            a_end: n,
            b_start: 0,
            b_end: m,
        }];
    }
    let width = m + 1;
    let mut dp = vec![0u32; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let val = if a[i] == b[j] {
                dp[(i + 1) * width + j + 1] + 1
            } else {
                dp[(i + 1) * width + j].max(dp[i * width + j + 1])
            };
            dp[i * width + j] = val;
        }
    }
    let mut ops: Vec<DiffOp> = Vec::new();
    let push = |op: DiffOp, ops: &mut Vec<DiffOp>| {
        if let Some(last) = ops.last_mut() {
            if !last.equal && !op.equal {
                last.a_end = op.a_end;
                last.b_end = op.b_end;
                return;
            }
        }
        ops.push(op);
    };
    let mut i = 0usize;
    let mut j = 0usize;
    while i < n && j < m {
        if a[i] == b[j] {
            push(
                DiffOp {
                    equal: true,
                    a_start: i,
                    a_end: i + 1,
                    b_start: j,
                    b_end: j + 1,
                },
                &mut ops,
            );
            i += 1;
            j += 1;
        } else if dp[(i + 1) * width + j] >= dp[i * width + j + 1] {
            push(
                DiffOp {
                    equal: false,
                    a_start: i,
                    a_end: i + 1,
                    b_start: j,
                    b_end: j,
                },
                &mut ops,
            );
            i += 1;
        } else {
            push(
                DiffOp {
                    equal: false,
                    a_start: i,
                    a_end: i,
                    b_start: j,
                    b_end: j + 1,
                },
                &mut ops,
            );
            j += 1;
        }
    }
    if i < n || j < m {
        push(
            DiffOp {
                equal: false,
                a_start: i,
                a_end: n,
                b_start: j,
                b_end: m,
            },
            &mut ops,
        );
    }
    ops
}

/// 合并本地与远端内容：单侧改动直接保留，双方均改动的片段按「本地 + 远端」合并
pub fn merge_texts(local: &str, remote: &str) -> String {
    let a: Vec<String> = local.split('\n').map(|s| s.to_string()).collect();
    let b: Vec<String> = remote.split('\n').map(|s| s.to_string()).collect();
    let mut out: Vec<String> = Vec::new();
    for op in diff_ops(&a, &b) {
        if op.equal {
            for k in op.a_start..op.a_end {
                out.push(a[k].clone());
            }
            continue;
        }
        let local_block = &a[op.a_start..op.a_end];
        let remote_block = &b[op.b_start..op.b_end];
        if local_block.is_empty() {
            out.extend(remote_block.iter().cloned());
        } else if remote_block.is_empty() {
            out.extend(local_block.iter().cloned());
        } else {
            out.extend(local_block.iter().cloned());
            out.extend(remote_block.iter().cloned());
        }
    }
    out.join("\n")
}

fn load_baseline(state_path: &Path, key: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    if let Ok(text) = fs::read_to_string(state_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            if let Some(obj) = v.get(key).and_then(|x| x.as_object()) {
                for (k, val) in obj {
                    if let Some(s) = val.as_str() {
                        map.insert(k.clone(), s.to_string());
                    }
                }
            }
        }
    }
    map
}

fn save_baseline(state_path: &Path, key: &str, baseline: &BTreeMap<String, String>) -> Result<(), String> {
    let mut all: Value = fs::read_to_string(state_path)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}));
    let mut obj = serde_json::Map::new();
    for (k, v) in baseline {
        obj.insert(k.clone(), Value::String(v.clone()));
    }
    all[key] = Value::Object(obj);
    if let Some(parent) = state_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let text = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
    fs::write(state_path, text).map_err(|e| e.to_string())
}

pub fn send_progress<F: Fn(Value)>(on_progress: &F, key: &str, status: &str, message: &str) {
    on_progress(json!({ "key": key, "status": status, "message": message }));
}

pub fn run_sync<F: Fn(Value)>(
    data_dir: &Path,
    config: Option<&Config>,
    state_path: &Path,
    on_progress: F,
) -> Value {
    send_progress(&on_progress, "check", "running", "");
    let Some(cfg) = config else {
        send_progress(&on_progress, "check", "failed", "尚未配置 Gitee 仓库或私人令牌");
        return json!({ "state": "unconfigured", "dataDir": data_dir.to_string_lossy() });
    };
    let resolved = resolve_gitee(cfg);
    if resolved.owner.is_empty() || resolved.repo.is_empty() || resolved.token.is_empty() {
        send_progress(&on_progress, "check", "failed", "尚未配置 Gitee 仓库或私人令牌");
        return json!({ "state": "unconfigured", "dataDir": data_dir.to_string_lossy() });
    }
    let remote_path_trim = cfg.remote_path.trim_matches('/').to_string();
    let prefix = if remote_path_trim.is_empty() {
        String::new()
    } else {
        format!("{}/", remote_path_trim)
    };
    let key = format!(
        "{}/{}/{}/{}",
        resolved.owner, resolved.repo, resolved.branch, remote_path_trim
    );

    let tree = match gitee::get_repo(&resolved).and_then(|_| gitee::get_tree(&resolved)) {
        Ok(t) => t,
        Err(err) => {
            send_progress(&on_progress, "check", "failed", &err);
            return json!({ "state": "error", "step": "check", "message": err, "dataDir": data_dir.to_string_lossy() });
        }
    };
    send_progress(&on_progress, "check", "done", "");

    let mut remote_sha_map: BTreeMap<String, String> = BTreeMap::new();
    for (path, sha) in tree {
        if !prefix.is_empty() && !path.starts_with(&prefix) {
            continue;
        }
        let rel = if prefix.is_empty() {
            path.clone()
        } else {
            path[prefix.len()..].to_string()
        };
        remote_sha_map.insert(rel, sha);
    }

    let mut local_files = scan_local(data_dir);
    let mut local_sha_map: BTreeMap<String, String> = BTreeMap::new();
    for (rel, content) in &local_files {
        local_sha_map.insert(rel.clone(), blob_sha(content));
    }
    let baseline = load_baseline(state_path, &key);
    let actions = plan_sync(&local_sha_map, &remote_sha_map, &baseline);

    let mut downloaded = 0u32;
    let mut uploaded = 0u32;
    let mut merged = 0u32;
    let mut deleted_local = 0u32;
    let mut deleted_remote = 0u32;
    let mut conflicts: Vec<String> = Vec::new();
    let message = format!("sync: {}", Local::now().to_rfc3339());

    // 下载
    let downloads: Vec<&Action> = actions.iter().filter(|a| a.kind == ActionKind::Download).collect();
    send_progress(&on_progress, "download", if downloads.is_empty() { "done" } else { "running" }, "");
    for action in &downloads {
        let remote_rel = format!("{}{}", prefix, action.path);
        match gitee::get_file(&resolved, &remote_rel) {
            Ok((content, _)) => {
                let target = data_dir.join(&action.path);
                if let Some(parent) = target.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Err(e) = fs::write(&target, &content) {
                    let msg = format!("{}: {}", action.path, e);
                    send_progress(&on_progress, "download", "failed", &msg);
                    return json!({ "state": "error", "step": "download", "message": msg, "dataDir": data_dir.to_string_lossy() });
                }
                local_sha_map.insert(action.path.clone(), blob_sha(&content));
                local_files.insert(action.path.clone(), content);
                downloaded += 1;
            }
            Err(err) => {
                let msg = format!("{}: {}", action.path, err);
                send_progress(&on_progress, "download", "failed", &msg);
                return json!({ "state": "error", "step": "download", "message": msg, "dataDir": data_dir.to_string_lossy() });
            }
        }
    }
    if !downloads.is_empty() {
        send_progress(&on_progress, "download", "done", "");
    }

    // 自动合并冲突文件
    let conflict_actions: Vec<&Action> = actions.iter().filter(|a| a.kind == ActionKind::Conflict).collect();
    send_progress(&on_progress, "merge", if conflict_actions.is_empty() { "done" } else { "running" }, "");
    for action in &conflict_actions {
        let remote_rel = format!("{}{}", prefix, action.path);
        match gitee::get_file(&resolved, &remote_rel) {
            Ok((remote_content, remote_sha)) => {
                let local_content = local_files.get(&action.path).cloned().unwrap_or_default();
                let merged_text = merge_texts(&local_content, &remote_content);
                let target = data_dir.join(&action.path);
                if let Some(parent) = target.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Err(e) = fs::write(&target, &merged_text) {
                    let msg = format!("{}: {}", action.path, e);
                    send_progress(&on_progress, "merge", "failed", &msg);
                    return json!({ "state": "error", "step": "merge", "message": msg, "dataDir": data_dir.to_string_lossy() });
                }
                local_sha_map.insert(action.path.clone(), blob_sha(&merged_text));
                local_files.insert(action.path.clone(), merged_text.clone());
                if let Err(err) = gitee::put_file(&resolved, &remote_rel, &merged_text, Some(&remote_sha), &message) {
                    let msg = format!("{}: {}", action.path, err);
                    send_progress(&on_progress, "merge", "failed", &msg);
                    return json!({ "state": "error", "step": "merge", "message": msg, "dataDir": data_dir.to_string_lossy() });
                }
                merged += 1;
                conflicts.push(action.path.clone());
            }
            Err(err) => {
                let msg = format!("{}: {}", action.path, err);
                send_progress(&on_progress, "merge", "failed", &msg);
                return json!({ "state": "error", "step": "merge", "message": msg, "dataDir": data_dir.to_string_lossy() });
            }
        }
    }
    if !conflict_actions.is_empty() {
        send_progress(&on_progress, "merge", "done", "");
    }

    // 上传本地变更
    let uploads: Vec<&Action> = actions.iter().filter(|a| a.kind == ActionKind::Upload).collect();
    send_progress(&on_progress, "upload", if uploads.is_empty() { "done" } else { "running" }, "");
    for action in &uploads {
        let remote_rel = format!("{}{}", prefix, action.path);
        let content = local_files.get(&action.path).cloned().unwrap_or_default();
        if let Err(err) = gitee::put_file(
            &resolved,
            &remote_rel,
            &content,
            action.remote_sha.as_deref(),
            &message,
        ) {
            let msg = format!("{}: {}", action.path, err);
            send_progress(&on_progress, "upload", "failed", &msg);
            return json!({ "state": "error", "step": "upload", "message": msg, "dataDir": data_dir.to_string_lossy() });
        }
        uploaded += 1;
    }
    if !uploads.is_empty() {
        send_progress(&on_progress, "upload", "done", "");
    }

    let deletes_remote: Vec<&Action> = actions.iter().filter(|a| a.kind == ActionKind::DeleteRemote).collect();
    send_progress(&on_progress, "upload", if deletes_remote.is_empty() { "done" } else { "running" }, "");
    for action in &deletes_remote {
        let remote_rel = format!("{}{}", prefix, action.path);
        let sha = action.remote_sha.clone().unwrap_or_default();
        if let Err(err) = gitee::delete_file(&resolved, &remote_rel, &sha, &message) {
            let msg = format!("{}: {}", action.path, err);
            send_progress(&on_progress, "upload", "failed", &msg);
            return json!({ "state": "error", "step": "upload", "message": msg, "dataDir": data_dir.to_string_lossy() });
        }
        local_files.remove(&action.path);
        local_sha_map.remove(&action.path);
        deleted_remote += 1;
    }
    if !deletes_remote.is_empty() {
        send_progress(&on_progress, "upload", "done", "");
    }

    for action in actions.iter().filter(|a| a.kind == ActionKind::DeleteLocal) {
        let target = data_dir.join(&action.path);
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        local_files.remove(&action.path);
        local_sha_map.remove(&action.path);
        deleted_local += 1;
    }

    let _ = save_baseline(state_path, &key, &local_sha_map);

    send_progress(&on_progress, "finish", "done", "");
    json!({
        "state": "ok",
        "dataDir": data_dir.to_string_lossy(),
        "downloaded": downloaded,
        "uploaded": uploaded,
        "merged": merged,
        "deletedLocal": deleted_local,
        "deletedRemote": deleted_remote,
        "conflicts": conflicts,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("todo-rust-test-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn blob_sha_matches_git() {
        assert_eq!(blob_sha("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
    }

    #[test]
    fn merge_texts_preserves_both_sides() {
        assert_eq!(merge_texts("# 任务\n正文", "# 任务\n正文"), "# 任务\n正文");
        assert_eq!(merge_texts("# 任务\n正文\n更多", "# 任务\n正文"), "# 任务\n正文\n更多");
        let both = merge_texts("# 任务\n本地改动", "# 任务\n远端改动");
        assert!(both.contains("本地改动"));
        assert!(both.contains("远端改动"));
    }

    #[test]
    fn plan_sync_and_encrypted_config() {
        let mut local = BTreeMap::new();
        local.insert("a.md".to_string(), "1".to_string());
        let mut remote = BTreeMap::new();
        remote.insert("b.md".to_string(), "2".to_string());
        remote.insert("c.md".to_string(), "3".to_string());
        let mut base = BTreeMap::new();
        base.insert("c.md".to_string(), "3".to_string());
        let actions = plan_sync(&local, &remote, &base);
        assert_eq!(actions.len(), 3);
        assert_eq!(actions[0].kind, ActionKind::Upload);
        assert_eq!(actions[1].kind, ActionKind::Download);
        assert_eq!(actions[2].kind, ActionKind::DeleteRemote);

        let dir = temp_dir("cfg");
        let path = dir.join("sync-config.enc");
        let input = json!({
            "remote": "https://gitee.com/alice/todo.git",
            "branch": "master",
            "remotePath": "",
            "access_token": "secret-token"
        });
        save_config(&path, &input).unwrap();
        let cfg = load_config(&path).unwrap();
        assert_eq!(cfg.access_token, "secret-token");
        assert_eq!(resolve_gitee(&cfg).owner, "alice");
        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("secret-token"));
        let _ = fs::remove_dir_all(&dir);
    }
}
