use std::collections::BTreeMap;
use std::sync::OnceLock;

use regex::Regex;

pub fn extract_title_pub(content: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^#{1,6}\s*").unwrap());
    let body = strip_frontmatter(content);
    for line in body.split('\n') {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let title = re.replace(trimmed, "").trim().to_string();
        if !title.is_empty() {
            return title;
        }
    }
    "无标题".to_string()
}

/// 解析 Markdown frontmatter（`---` 区块），返回 (属性, 正文)
pub fn parse_frontmatter(content: &str) -> (BTreeMap<String, String>, String) {
    let text = content.strip_prefix('\u{feff}').unwrap_or(content);
    let start_len = if text.starts_with("---\r\n") {
        5
    } else if text.starts_with("---\n") {
        4
    } else {
        return (BTreeMap::new(), content.to_string());
    };
    let rest = &text[start_len..];
    let mut idx = 0usize;
    let mut closing: Option<(usize, usize)> = None;
    while idx <= rest.len() {
        let line_end = rest[idx..].find('\n').map(|p| idx + p).unwrap_or(rest.len());
        let raw_line = &rest[idx..line_end];
        let line = raw_line
            .trim_end_matches('\r')
            .trim_end_matches([' ', '\t']);
        if line == "---" {
            let after = if line_end < rest.len() {
                line_end + 1
            } else {
                rest.len()
            };
            closing = Some((idx, after));
            break;
        }
        if line_end >= rest.len() {
            break;
        }
        idx = line_end + 1;
    }

    match closing {
        Some((end_line_start, after)) => {
            let attrs_text = &rest[..end_line_start];
            let mut attrs = BTreeMap::new();
            for raw in attrs_text.split('\n') {
                let line = raw.trim_end_matches('\r');
                if let Some(pos) = line.find(':') {
                    let key = line[..pos].trim();
                    let valid = !key.is_empty()
                        && key
                            .chars()
                            .enumerate()
                            .all(|(i, c)| {
                                if i == 0 {
                                    c.is_ascii_alphabetic() || c == '_'
                                } else {
                                    c.is_ascii_alphanumeric() || c == '_' || c == '-'
                                }
                            });
                    if valid {
                        let value = line[pos + 1..].trim().to_string();
                        attrs.insert(key.to_string(), value);
                    }
                }
            }
            (attrs, rest[after..].to_string())
        }
        None => (BTreeMap::new(), content.to_string()),
    }
}

pub fn strip_frontmatter(content: &str) -> String {
    parse_frontmatter(content).1
}

pub fn parse_priority(content: &str) -> u8 {
    let (attrs, _) = parse_frontmatter(content);
    match attrs.get("priority").and_then(|v| v.trim().parse::<i64>().ok()) {
        Some(v) => v.clamp(0, 7) as u8,
        None => 0,
    }
}

pub fn with_priority(content: &str, priority: i64) -> String {
    let value = priority.clamp(0, 7);
    let (mut attrs, body) = parse_frontmatter(content);
    attrs.insert("priority".to_string(), value.to_string());
    let mut out = String::from("---\n");
    for (k, v) in attrs {
        out.push_str(&k);
        out.push_str(": ");
        out.push_str(&v);
        out.push('\n');
    }
    out.push_str("---\n");
    out.push_str(&body);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_and_priority() {
        let plain = "# 任务\n正文";
        assert_eq!(parse_priority(plain), 0);
        assert_eq!(strip_frontmatter(plain), plain);

        let with = with_priority(plain, 6);
        assert_eq!(parse_priority(&with), 6);
        assert_eq!(strip_frontmatter(&with), plain);
        assert_eq!(parse_priority(&with_priority(plain, 99)), 7);
        assert_eq!(parse_priority(&with_priority(plain, -3)), 0);
        assert_eq!(extract_title_pub(&with), "任务");
        assert_eq!(with_priority(&with, 5).matches("priority:").count(), 1);
    }
}
