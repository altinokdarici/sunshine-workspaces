//! The built web UI: files from `WORKSPACES_WEB_ROOT`, or the copy embedded
//! at build time, with `index.html` for any other GET (client-side routes).

use std::path::PathBuf;

use axum::body::Body;
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::response::Response;

#[derive(rust_embed::RustEmbed)]
#[folder = "../../apps/web/dist/public"]
#[allow_missing = true]
struct Embedded;

#[derive(Clone, Debug)]
pub enum Web {
    /// Files under a directory on disk.
    Dir(PathBuf),
    /// The assets embedded in the binary.
    Embedded,
}

impl Web {
    /// The file at `rel` (or `rel/index.html` for a directory) and the name it was found as.
    fn read(&self, rel: &str) -> Option<(Vec<u8>, String)> {
        match self {
            Web::Dir(root) => {
                let mut path = root.join(rel);
                if path.is_dir() {
                    path = path.join("index.html");
                }
                let bytes = std::fs::read(&path).ok()?;
                Some((bytes, path.to_string_lossy().into_owned()))
            }
            Web::Embedded => {
                let rel = rel.trim_end_matches('/');
                if let Some(f) = Embedded::get(rel).filter(|_| !rel.is_empty()) {
                    return Some((f.data.into_owned(), rel.to_string()));
                }
                let index = if rel.is_empty() {
                    "index.html".to_string()
                } else {
                    format!("{rel}/index.html")
                };
                Embedded::get(&index).map(|f| (f.data.into_owned(), index))
            }
        }
    }

    /// Whether any web assets are available.
    pub fn available(&self) -> bool {
        self.read("index.html").is_some()
    }

    /// Serves `path` as a file (any method), else `index.html` for GET/HEAD, else 404.
    pub fn serve(&self, method: &Method, path: &str) -> Response {
        if let Some((bytes, name)) = safe_path(path).and_then(|rel| self.read(&rel)) {
            return file(method, &name, bytes);
        }
        if crate::is_get(method) {
            if let Some((bytes, name)) = self.read("index.html") {
                return file(method, &name, bytes);
            }
        }
        crate::not_found()
    }
}

/// The request path relative to the web root, or `None` for paths serveStatic rejects.
fn safe_path(path: &str) -> Option<String> {
    if path.contains('%') {
        return None;
    }
    let traversal = regex::Regex::new(r"(?:^|[/\\])\.{1,2}(?:$|[/\\])|[/\\]{2,}|\\").unwrap();
    if traversal.is_match(path) {
        return None;
    }
    Some(path.trim_start_matches('/').to_string())
}

fn file(method: &Method, name: &str, bytes: Vec<u8>) -> Response {
    let len = bytes.len();
    let body = if method == Method::HEAD || method == Method::OPTIONS {
        Body::empty()
    } else {
        Body::from(bytes)
    };
    let mut res = Response::new(body);
    *res.status_mut() = StatusCode::OK;
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime(name)));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    res
}

/// Hono's MIME table, for the types a web build contains.
fn mime(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "css" => "text/css; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "ico" => "image/x-icon",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "webmanifest" => "application/manifest+json",
        "xml" => "application/xml; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// A path segment percent-decoded as Hono decodes route params.
pub fn decode_param(s: &str) -> String {
    if !s.contains('%') {
        return s.to_string();
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && bytes[i + 1].is_ascii_hexdigit()
            && bytes[i + 2].is_ascii_hexdigit()
        {
            let hex = |b: u8| (b as char).to_digit(16).unwrap() as u8;
            out.push(hex(bytes[i + 1]) * 16 + hex(bytes[i + 2]));
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}
