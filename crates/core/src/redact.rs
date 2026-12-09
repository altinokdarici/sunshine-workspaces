//! Redaction of session-log lines shipped by boxes.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};
use ws_store::js::{len16, slice16, stringify};

const DROP_TYPES: [&str; 4] = [
    "hook.start",
    "hook.end",
    "session.binary_asset",
    "system.message",
];
const DROP_KEYS: [&str; 5] = [
    "encryptedContent",
    "encrypted_content",
    "reasoningOpaque",
    "signature",
    "transformedContent",
];
const MAX_STRING: usize = 32 * 1024;
const MAX_LINE: usize = 1024 * 1024;
const MAX_DEPTH: usize = 32;

/// Patterns follow JS semantics: ASCII word boundaries and ASCII-only case folding.
fn secrets() -> &'static [(Regex, &'static str)] {
    static S: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    S.get_or_init(|| {
        vec![
            (
                Regex::new(r"(?-u:\b)(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})")
                    .unwrap(),
                "[REDACTED]",
            ),
            (
                Regex::new(r"(?-u:\b)eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}")
                    .unwrap(),
                "[REDACTED]",
            ),
            (
                Regex::new(r"(?-u:\b)((?i-u:bearer|basic))(\s+)[A-Za-z0-9._~+/=-]{8,}").unwrap(),
                "${1}${2}[REDACTED]",
            ),
            (
                Regex::new(r#"(?-u:\b)(?i-u:sig)=[^&\s"']+"#).unwrap(),
                "sig=[REDACTED]",
            ),
        ]
    })
}

pub fn redact_string(s: &str) -> String {
    let mut out = s.to_string();
    for (re, rep) in secrets() {
        if re.is_match(&out) {
            out = re.replace_all(&out, *rep).into_owned();
        }
    }
    if len16(&out) > MAX_STRING {
        format!("{}…[truncated]", slice16(&out, MAX_STRING))
    } else {
        out
    }
}

fn scrub(value: Value, depth: usize) -> Value {
    match value {
        Value::String(s) => Value::String(redact_string(&s)),
        Value::Array(_) | Value::Object(_) if depth >= MAX_DEPTH => json!("[truncated]"),
        Value::Array(a) => Value::Array(a.into_iter().map(|v| scrub(v, depth + 1)).collect()),
        Value::Object(o) => Value::Object(
            o.into_iter()
                .filter(|(k, _)| !DROP_KEYS.contains(&k.as_str()))
                .map(|(k, v)| (k, scrub(v, depth + 1)))
                .collect::<Map<_, _>>(),
        ),
        v => v,
    }
}

/// Redacts one session-log line from a box. Returns `None` for lines to
/// drop: malformed JSON, non-objects, dropped types and `blocked_type`.
pub fn redact_line(line: &str, blocked_type: &str) -> Option<String> {
    let event: Value = serde_json::from_str(line).ok()?;
    let ty = event.as_object()?.get("type")?.as_str()?.to_string();
    if DROP_TYPES.contains(&ty.as_str()) || ty == blocked_type {
        return None;
    }
    let id = event.get("id").and_then(Value::as_str).map(String::from);
    let out = stringify(&scrub(event, 0));
    if len16(&out) <= MAX_LINE {
        return Some(out);
    }
    let mut o = Map::new();
    o.insert("type".into(), json!(ty));
    if let Some(id) = id {
        o.insert("id".into(), json!(id));
    }
    o.insert("data".into(), json!({ "truncated": true }));
    Some(stringify(&Value::Object(o)))
}
