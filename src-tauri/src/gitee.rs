use std::sync::OnceLock;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use regex::Regex;
use serde_json::{json, Value};

const API_BASE: &str = "https://gitee.com/api/v5";
const ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

#[derive(Clone, Debug)]
pub struct Resolved {
    pub owner: String,
    pub repo: String,
    pub branch: String,
    pub token: String,
}

fn cred_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^https?://([^/@]+)@").unwrap())
}
fn https_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^https?://(?:www\.)?gitee\.com/([^/]+)/([^/]+?)(?:\.git)?/?$").unwrap()
    })
}
fn ssh_scp_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^git@gitee\.com:([^/]+)/([^/]+?)(?:\.git)?/?$").unwrap())
}
fn ssh_url_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^ssh://git@gitee\.com/([^/]+)/([^/]+?)(?:\.git)?/?$").unwrap()
    })
}

/// 解析 Gitee remote 地址，返回 (owner, repo, 内嵌令牌)
pub fn parse_gitee_remote(url: &str) -> Option<(String, String, String)> {
    let mut cleaned = url.trim().to_string();
    let mut token = String::new();
    if let Some(cap) = cred_re().captures(&cleaned) {
        let auth = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        token = match auth.find(':') {
            Some(pos) => auth[pos + 1..].to_string(),
            None => auth.to_string(),
        };
        let m = cap.get(0).unwrap();
        cleaned = format!("https://{}", &cleaned[m.end()..]);
    }
    let caps = https_re()
        .captures(&cleaned)
        .or_else(|| ssh_scp_re().captures(&cleaned))
        .or_else(|| ssh_url_re().captures(&cleaned))?;
    let owner = caps.get(1)?.as_str().to_string();
    let repo = caps.get(2)?.as_str().to_string();
    Some((owner, repo, token))
}

fn encode_path(file_path: &str) -> String {
    file_path
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|seg| utf8_percent_encode(seg, ENCODE_SET).to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(30))
        .build()
}

fn build_url(owner: &str, repo: &str, suffix: &str, token: &str) -> String {
    let base = format!(
        "{}/repos/{}/{}",
        API_BASE,
        utf8_percent_encode(owner, ENCODE_SET),
        utf8_percent_encode(repo, ENCODE_SET)
    );
    let mut url = format!("{}{}", base, suffix);
    let sep = if url.contains('?') { '&' } else { '?' };
    url.push(sep);
    url.push_str("access_token=");
    url.push_str(&utf8_percent_encode(token, ENCODE_SET).to_string());
    url
}

fn parse_message(payload: &Value, text: &str, status: u16) -> String {
    if let Some(msg) = payload.get("message").and_then(|v| v.as_str()) {
        return msg.to_string();
    }
    if let Some(msg) = payload.get("error").and_then(|v| v.as_str()) {
        return msg.to_string();
    }
    if !text.is_empty() {
        return text.to_string();
    }
    format!("HTTP {}", status)
}

fn request(method: &str, url: &str, body: Option<&Value>) -> Result<Value, String> {
    let ag = agent();
    let req = ag.request(method, url);
    let result = match body {
        Some(b) => req
            .set("Content-Type", "application/json")
            .send_json(b.clone()),
        None => req.call(),
    };
    match result {
        Ok(resp) => {
            let text = resp.into_string().map_err(|e| format!("读取 Gitee 响应失败：{}", e))?;
            if text.is_empty() {
                return Ok(Value::Null);
            }
            match serde_json::from_str::<Value>(&text) {
                Ok(v) => Ok(v),
                Err(_) => Ok(Value::String(text)),
            }
        }
        Err(ureq::Error::Status(code, resp)) => {
            let text = resp.into_string().unwrap_or_default();
            let payload: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            Err(parse_message(&payload, &text, code))
        }
        Err(e) => Err(format!("请求 Gitee 失败：{}", e)),
    }
}

pub fn get_repo(cfg: &Resolved) -> Result<Value, String> {
    let url = build_url(&cfg.owner, &cfg.repo, "", &cfg.token);
    request("GET", &url, None)
}

pub fn get_tree(cfg: &Resolved) -> Result<Vec<(String, String)>, String> {
    let url = build_url(
        &cfg.owner,
        &cfg.repo,
        &format!("/git/trees/{}?recursive=1", utf8_percent_encode(&cfg.branch, ENCODE_SET)),
        &cfg.token,
    );
    let result = request("GET", &url, None)?;
    let entries = if let Some(arr) = result.as_array() {
        arr.clone()
    } else if let Some(arr) = result.get("tree").and_then(|v| v.as_array()) {
        arr.clone()
    } else {
        Vec::new()
    };
    let mut out = Vec::new();
    for entry in entries {
        let typ = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if typ != "blob" {
            continue;
        }
        let path = entry.get("path").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let sha = entry.get("sha").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if !path.is_empty() {
            out.push((path, sha));
        }
    }
    Ok(out)
}

pub fn get_file(cfg: &Resolved, file_path: &str) -> Result<(String, String), String> {
    let url = build_url(
        &cfg.owner,
        &cfg.repo,
        &format!(
            "/contents/{}?ref={}",
            encode_path(file_path),
            utf8_percent_encode(&cfg.branch, ENCODE_SET)
        ),
        &cfg.token,
    );
    let result = request("GET", &url, None)?;
    let content = result
        .get("content")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("远端文件返回格式异常：{}", file_path))?;
    let cleaned: String = content.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = B64
        .decode(cleaned.as_bytes())
        .map_err(|_| format!("远端文件内容解码失败：{}", file_path))?;
    let text = String::from_utf8_lossy(&bytes).to_string();
    let sha = result
        .get("sha")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Ok((text, sha))
}

pub fn put_file(
    cfg: &Resolved,
    file_path: &str,
    content: &str,
    sha: Option<&str>,
    message: &str,
) -> Result<(), String> {
    let url = build_url(
        &cfg.owner,
        &cfg.repo,
        &format!("/contents/{}", encode_path(file_path)),
        &cfg.token,
    );
    let mut body = json!({
        "access_token": cfg.token,
        "content": B64.encode(content.as_bytes()),
        "message": message,
        "branch": cfg.branch,
    });
    if let Some(s) = sha {
        if !s.is_empty() {
            body["sha"] = json!(s);
        }
    }
    let method = if sha.map(|s| !s.is_empty()).unwrap_or(false) {
        "PUT"
    } else {
        "POST"
    };
    request(method, &url, Some(&body))?;
    Ok(())
}

pub fn delete_file(cfg: &Resolved, file_path: &str, sha: &str, message: &str) -> Result<(), String> {
    let url = build_url(
        &cfg.owner,
        &cfg.repo,
        &format!("/contents/{}", encode_path(file_path)),
        &cfg.token,
    );
    let body = json!({
        "access_token": cfg.token,
        "message": message,
        "branch": cfg.branch,
        "sha": sha,
    });
    request("DELETE", &url, Some(&body))?;
    Ok(())
}
