use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::UNIX_EPOCH;

use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::markdown::{extract_title_pub, parse_priority, strip_frontmatter, with_priority};

pub const TODO_DIR: &str = "todo";
pub const DONE_DIR: &str = "done";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub rel_path: String,
    pub name: String,
    pub title: String,
    pub excerpt: String,
    pub priority: u8,
    pub mtime: f64,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

fn invalid_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"[<>:"/\\|?*\x00-\x1f]"#).unwrap())
}
fn spaces_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+").unwrap())
}
fn trim_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[.\-]+|[.\-]+$").unwrap())
}
fn timestamp_re1() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\d{8}-\d{6}-").unwrap())
}
fn timestamp_re2() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\d{4}-\d{2}-\d{2}[-_T ]\d{2}[:.]\d{2}(?:[:.]\d{2})?[-_]?").unwrap())
}
fn date_dir_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap())
}
fn create_heading_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^#+\s*").unwrap())
}
fn txt_heading_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*#{1,6}\s+\S").unwrap())
}
fn txt_heading_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*#{1,6}\s+").unwrap())
}

pub fn sanitize_filename(name: &str) -> String {
    let s = invalid_name_re().replace_all(name, "").to_string();
    let s = spaces_re().replace_all(&s, "-").to_string();
    let s = trim_name_re().replace(&s, "").to_string();
    s.chars().take(80).collect()
}

fn to_posix(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

pub fn strip_timestamp(name: &str) -> String {
    let s = timestamp_re1().replace(name, "").to_string();
    timestamp_re2().replace(&s, "").to_string()
}

fn split_ext(base: &str) -> (String, String) {
    match base.rfind('.') {
        Some(idx) if idx > 0 => (base[..idx].to_string(), base[idx..].to_string()),
        _ => (base.to_string(), String::new()),
    }
}

fn file_stem_of(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn unique_path(dir: &Path, base_name: &str) -> PathBuf {
    let (stem, ext_raw) = split_ext(base_name);
    let ext = if ext_raw.is_empty() {
        ".md".to_string()
    } else {
        ext_raw
    };
    let stem = if stem.is_empty() {
        "todo".to_string()
    } else {
        stem
    };
    let mut candidate = dir.join(format!("{}{}", stem, ext));
    let mut counter = 1u32;
    while candidate.exists() {
        candidate = dir.join(format!("{}-{}{}", stem, counter, ext));
        counter += 1;
    }
    candidate
}

pub fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(std::path::MAIN_SEPARATOR.to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(s) => out.push(s),
        }
    }
    out
}

pub fn normalize_newlines(s: &str) -> String {
    s.replace("\r\n", "\n").replace('\r', "\n")
}

fn now_date_stamp() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn mtime_millis(full: &Path) -> f64 {
    match fs::metadata(full).and_then(|m| m.modified()) {
        Ok(t) => match t.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_secs_f64() * 1000.0,
            Err(_) => 0.0,
        },
        Err(_) => 0.0,
    }
}

pub fn extract_title(content: &str) -> String {
    extract_title_pub(content)
}

#[derive(Clone)]
pub struct Storage {
    pub root: PathBuf,
    pub todo_abs: PathBuf,
    pub done_abs: PathBuf,
}

impl Storage {
    pub fn new(base_dir: &Path) -> Self {
        let root = normalize_lexical(&base_dir.to_path_buf());
        let todo_abs = root.join(TODO_DIR);
        let done_abs = root.join(DONE_DIR);
        let s = Storage {
            root,
            todo_abs,
            done_abs,
        };
        let _ = s.ensure_dirs();
        s
    }

    pub fn ensure_dirs(&self) -> Result<(), String> {
        fs::create_dir_all(&self.todo_abs).map_err(|e| e.to_string())?;
        fs::create_dir_all(&self.done_abs).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn resolve_safe(&self, rel_path: &str) -> Result<PathBuf, String> {
        let joined = self.root.join(rel_path);
        let full = normalize_lexical(&joined);
        if full != self.root && !full.starts_with(&self.root) {
            return Err("非法文件路径".to_string());
        }
        Ok(full)
    }

    fn make_item(
        &self,
        rel_path: &str,
        content: &str,
        full_path: &Path,
        extra_status: &str,
        extra_date: Option<String>,
    ) -> Item {
        let mtime = mtime_millis(full_path);
        let body = strip_frontmatter(content);
        let lines: Vec<String> = body
            .split('\n')
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        let file_stem = file_stem_of(full_path);
        let cleaned_stem = strip_timestamp(&file_stem);
        let title = if cleaned_stem.is_empty() {
            extract_title(content)
        } else {
            cleaned_stem
        };
        let excerpt = lines
            .get(1)
            .map(|s| s.chars().take(120).collect())
            .unwrap_or_default();
        Item {
            rel_path: rel_path.replace('\\', "/"),
            name: full_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default(),
            title,
            excerpt,
            priority: parse_priority(content),
            mtime,
            status: extra_status.to_string(),
            date: extra_date,
        }
    }

    pub fn list_todos(&self) -> Result<Vec<Item>, String> {
        self.ensure_dirs()?;
        let mut items = Vec::new();
        let rd = fs::read_dir(&self.todo_abs).map_err(|e| e.to_string())?;
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.to_lowercase().ends_with(".md") {
                continue;
            }
            let full = entry.path();
            if !full.is_file() {
                continue;
            }
            let content = fs::read_to_string(&full).unwrap_or_default();
            let rel = format!("{}/{}", TODO_DIR, name);
            items.push(self.make_item(&rel, &content, &full, "todo", None));
        }
        items.sort_by(|a, b| {
            b.priority
                .cmp(&a.priority)
                .then_with(|| b.mtime.partial_cmp(&a.mtime).unwrap_or(std::cmp::Ordering::Equal))
        });
        Ok(items)
    }

    pub fn list_done(&self) -> Result<Vec<Item>, String> {
        self.ensure_dirs()?;
        let mut items = Vec::new();
        let rd = fs::read_dir(&self.done_abs).map_err(|e| e.to_string())?;
        for entry in rd.flatten() {
            let entry_name = entry.file_name().to_string_lossy().to_string();
            let dir_path = entry.path();
            if date_dir_re().is_match(&entry_name) && dir_path.is_dir() {
                if let Ok(sub) = fs::read_dir(&dir_path) {
                    for f in sub.flatten() {
                        let name = f.file_name().to_string_lossy().to_string();
                        if !name.to_lowercase().ends_with(".md") {
                            continue;
                        }
                        let full = f.path();
                        if !full.is_file() {
                            continue;
                        }
                        let content = fs::read_to_string(&full).unwrap_or_default();
                        let rel = format!("{}/{}/{}", DONE_DIR, entry_name, name);
                        items.push(self.make_item(&rel, &content, &full, "done", Some(entry_name.clone())));
                    }
                }
            }
        }
        // 兼容直接放在 done/ 根目录的历史文件
        for entry in fs::read_dir(&self.done_abs).map_err(|e| e.to_string())?.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.to_lowercase().ends_with(".md") {
                continue;
            }
            let full = entry.path();
            if !full.is_file() {
                continue;
            }
            let content = fs::read_to_string(&full).unwrap_or_default();
            let mt = mtime_millis(&full);
            let date = {
                use chrono::TimeZone;
                let secs = (mt / 1000.0) as i64;
                let nanos = ((mt as u64 % 1000) * 1_000_000) as u32;
                Local
                    .timestamp_opt(secs, nanos)
                    .single()
                    .map(|d| d.format("%Y-%m-%d").to_string())
                    .unwrap_or_else(now_date_stamp)
            };
            let rel = format!("{}/{}", DONE_DIR, name);
            items.push(self.make_item(&rel, &content, &full, "done", Some(date)));
        }
        items.sort_by(|a, b| {
            let da = a.date.clone().unwrap_or_default();
            let db = b.date.clone().unwrap_or_default();
            db.cmp(&da)
                .then_with(|| b.priority.cmp(&a.priority))
                .then_with(|| b.mtime.partial_cmp(&a.mtime).unwrap_or(std::cmp::Ordering::Equal))
        });
        Ok(items)
    }

    pub fn read_todo(&self, rel_path: &str) -> Result<String, String> {
        let full = self.resolve_safe(rel_path)?;
        if !full.is_file() {
            return Err("文件不存在".to_string());
        }
        fs::read_to_string(&full).map_err(|e| e.to_string())
    }

    pub fn write_todo(&self, rel_path: &str, content: &str) -> Result<Item, String> {
        let full = self.resolve_safe(rel_path)?;
        if !full.is_file() {
            return Err("文件不存在".to_string());
        }
        fs::write(&full, content).map_err(|e| e.to_string())?;
        let extra = self.item_extra_for(&full);
        Ok(self.make_item(rel_path, content, &full, &extra.0, extra.1))
    }

    pub fn set_priority(&self, rel_path: &str, priority: i64) -> Result<Item, String> {
        let full = self.resolve_safe(rel_path)?;
        if !full.is_file() {
            return Err("文件不存在".to_string());
        }
        let current = fs::read_to_string(&full).map_err(|e| e.to_string())?;
        let text = with_priority(&current, priority);
        fs::write(&full, &text).map_err(|e| e.to_string())?;
        let extra = self.item_extra_for(&full);
        Ok(self.make_item(rel_path, &text, &full, &extra.0, extra.1))
    }

    pub fn create_todo(&self, content: &str) -> Result<Item, String> {
        self.ensure_dirs()?;
        let text = content.trim();
        if text.is_empty() {
            return Err("内容不能为空".to_string());
        }
        let body = if create_heading_re().is_match(text) {
            create_heading_re().replace(text, "# ").to_string()
        } else {
            format!("# {}", text)
        };
        let slug = {
            let s = sanitize_filename(&extract_title(&body));
            if s.is_empty() {
                "todo".to_string()
            } else {
                s
            }
        };
        let full = unique_path(&self.todo_abs, &format!("{}.md", slug));
        fs::write(&full, &body).map_err(|e| e.to_string())?;
        let name = full.file_name().unwrap().to_string_lossy().to_string();
        let rel = format!("{}/{}", TODO_DIR, name);
        Ok(self.make_item(&rel, &body, &full, "todo", None))
    }

    pub fn import_todo(&self, file_name: &str, content: &str) -> Result<Item, String> {
        self.ensure_dirs()?;
        let raw_name = file_name.trim();
        let ext = Path::new(raw_name)
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
            .unwrap_or_default();
        if ext != ".md" && ext != ".txt" {
            return Err("仅支持导入 .md 或 .txt 文件".to_string());
        }
        let stripped = content.strip_prefix('\u{feff}').unwrap_or(content);
        let text = normalize_newlines(stripped);
        if text.trim().is_empty() {
            return Err("文件内容为空".to_string());
        }
        let stem_raw = file_stem_of(Path::new(raw_name));
        let mut stem = sanitize_filename(&stem_raw);
        if stem.is_empty() {
            stem = "todo".to_string();
        }
        let body = if ext == ".txt" {
            let mut b = if txt_heading_re().is_match(&text) {
                txt_heading_prefix_re().replace(&text, "# ").to_string()
            } else {
                format!("# {}\n\n{}", stem, text)
            };
            if !b.ends_with('\n') {
                b.push('\n');
            }
            b
        } else {
            text.clone()
        };
        let full = unique_path(&self.todo_abs, &format!("{}.md", stem));
        fs::write(&full, &body).map_err(|e| e.to_string())?;
        let name = full.file_name().unwrap().to_string_lossy().to_string();
        let rel = format!("{}/{}", TODO_DIR, name);
        Ok(self.make_item(&rel, &body, &full, "todo", None))
    }

    pub fn complete_todo(&self, rel_path: &str, date: Option<&str>) -> Result<Item, String> {
        let source = self.resolve_safe(rel_path)?;
        if !source.is_file() {
            return Err("文件不存在".to_string());
        }
        let target_date = date
            .map(|s| s.to_string())
            .unwrap_or_else(now_date_stamp);
        let target_dir = self.done_abs.join(&target_date);
        fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        let base = source.file_name().unwrap().to_string_lossy().to_string();
        let target = unique_path(&target_dir, &base);
        fs::rename(&source, &target).map_err(|e| e.to_string())?;
        let content = fs::read_to_string(&target).map_err(|e| e.to_string())?;
        let name = target.file_name().unwrap().to_string_lossy().to_string();
        let rel = format!("{}/{}/{}", DONE_DIR, target_date, name);
        Ok(self.make_item(&rel, &content, &target, "done", Some(target_date)))
    }

    pub fn redo_todo(&self, rel_path: &str) -> Result<Item, String> {
        let source = self.resolve_safe(rel_path)?;
        if !source.is_file() {
            return Err("文件不存在".to_string());
        }
        let rel = full_to_rel(&self.root, &source);
        if !rel.starts_with(&format!("{}/", DONE_DIR)) {
            return Err("只能重做已完成的待办".to_string());
        }
        self.ensure_dirs()?;
        let content = fs::read_to_string(&source).map_err(|e| e.to_string())?;
        let base = source.file_name().unwrap().to_string_lossy().to_string();
        let cleaned = strip_timestamp(&base);
        let clean_name = if cleaned.is_empty() { base } else { cleaned };
        let target = unique_path(&self.todo_abs, &clean_name);
        fs::copy(&source, &target).map_err(|e| e.to_string())?;
        let name = target.file_name().unwrap().to_string_lossy().to_string();
        let rel_new = format!("{}/{}", TODO_DIR, name);
        Ok(self.make_item(&rel_new, &content, &target, "todo", None))
    }

    pub fn delete_todo(&self, rel_path: &str) -> Result<bool, String> {
        let full = self.resolve_safe(rel_path)?;
        if !fulfill_is_file(&full) {
            return Err("文件不存在".to_string());
        }
        fs::remove_file(&full).map_err(|e| e.to_string())?;
        Ok(true)
    }

    fn item_extra_for(&self, full: &Path) -> (String, Option<String>) {
        let rel = full_to_rel(&self.root, full);
        let parts: Vec<&str> = rel.split('/').collect();
        if parts.first().copied() != Some(DONE_DIR) {
            return ("todo".to_string(), None);
        }
        let date = match parts.get(1) {
            Some(seg) if date_dir_re().is_match(seg) => seg.to_string(),
            _ => {
                use chrono::TimeZone;
                let mt = mtime_millis(full);
                let secs = (mt / 1000.0) as i64;
                Local
                    .timestamp_opt(secs, 0)
                    .single()
                    .map(|d| d.format("%Y-%m-%d").to_string())
                    .unwrap_or_else(now_date_stamp)
            }
        };
        ("done".to_string(), Some(date))
    }

    pub fn rename_todo(&self, rel_path: &str, new_name: &str) -> Result<Item, String> {
        let full = self.resolve_safe(rel_path)?;
        if !full.is_file() {
            return Err("文件不存在".to_string());
        }
        let cleaned = sanitize_filename(new_name.trim());
        if cleaned.is_empty() {
            return Err("名称不能为空".to_string());
        }
        let dir = full.parent().unwrap().to_path_buf();
        let current_stem = file_stem_of(&full);
        let extra = self.item_extra_for(&full);
        if current_stem.to_lowercase() == cleaned.to_lowercase() {
            let content = fs::read_to_string(&full).map_err(|e| e.to_string())?;
            let rel = full_to_rel(&self.root, &full);
            return Ok(self.make_item(&rel, &content, &full, &extra.0, extra.1));
        }
        let target = unique_path(&dir, &format!("{}.md", cleaned));
        fs::rename(&full, &target).map_err(|e| e.to_string())?;
        let content = fs::read_to_string(&target).map_err(|e| e.to_string())?;
        let extra2 = self.item_extra_for(&target);
        let rel = full_to_rel(&self.root, &target);
        Ok(self.make_item(&rel, &content, &target, &extra2.0, extra2.1))
    }
}

fn fulfill_is_file(p: &Path) -> bool {
    p.is_file()
}

pub fn full_to_rel(root: &Path, full: &Path) -> String {
    match full.strip_prefix(root) {
        Ok(rel) => to_posix(rel),
        Err(_) => to_posix(full),
    }
}

/// 旧版根目录迁移：若 app 目录下有 todo/done 且 data 下没有，则移入 data
pub fn migrate_legacy_data(app_dir: &Path) -> PathBuf {
    let data_dir = app_dir.join("data");
    let _ = fs::create_dir_all(&data_dir);
    for dir_name in [TODO_DIR, DONE_DIR] {
        let legacy = app_dir.join(dir_name);
        if !legacy.is_dir() {
            continue;
        }
        let target = data_dir.join(dir_name);
        if !target.exists() {
            let _ = fs::rename(&legacy, &target);
            continue;
        }
        if let Ok(rd) = fs::read_dir(&legacy) {
            for entry in rd.flatten() {
                let src = entry.path();
                merge_entry(&src, &target);
            }
        }
        let _ = fs::remove_dir(&legacy);
    }
    data_dir
}

fn merge_entry(src: &Path, dest_dir: &Path) {
    let name = match src.file_name() {
        Some(n) => n.to_string_lossy().to_string(),
        None => return,
    };
    let mut target = dest_dir.join(&name);
    if src.is_dir() && target.is_dir() {
        if let Ok(rd) = fs::read_dir(src) {
            for entry in rd.flatten() {
                merge_entry(&entry.path(), &target);
            }
        }
        let _ = fs::remove_dir(src);
        return;
    }
    if target.exists() {
        let (stem, ext) = split_ext(&name);
        let mut counter = 1u32;
        let stem = if stem.is_empty() { name.clone() } else { stem };
        loop {
            target = dest_dir.join(format!("{}-{}{}", stem, counter, ext));
            if !target.exists() {
                break;
            }
            counter += 1;
        }
    }
    let _ = fs::rename(src, &target);
}
