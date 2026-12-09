//! `TranscriptStore` on local files: `<root>/<namespace>/<key>.jsonl`, one line
//! per entry. Appends from this process are serialized per file; a crash
//! mid-append leaves at most an unterminated tail, which is ignored and
//! truncated before the next append. Not safe for several processes sharing
//! one directory.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use ws_store::{check_lines, fill_page, StoreError, TranscriptPage, TranscriptStore};

pub struct FileTranscripts {
    root: PathBuf,
    files: Mutex<HashMap<PathBuf, Arc<Mutex<Option<Index>>>>>,
}

/// Byte offset of each complete line's start, and the end of the last one.
#[derive(Default)]
struct Index {
    starts: Vec<u64>,
    end: u64,
}

fn other(e: impl std::fmt::Display) -> StoreError {
    StoreError::Other(e.to_string())
}

/// Transcripts under `root`, created on first append.
pub fn file_transcripts(root: impl Into<PathBuf>) -> FileTranscripts {
    FileTranscripts {
        root: root.into(),
        files: Mutex::new(HashMap::new()),
    }
}

/// A file name safe on any filesystem and never `.`/`..`: bytes outside
/// `[A-Za-z0-9_-]` become `%XX`.
fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn load(path: &Path) -> Result<Index, StoreError> {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Index::default()),
        Err(e) => return Err(other(e)),
    };
    let mut index = Index::default();
    let mut reader = BufReader::with_capacity(1 << 16, file);
    let mut pos = 0u64;
    let mut line_start = 0u64;
    loop {
        let buf = reader.fill_buf().map_err(other)?;
        if buf.is_empty() {
            break;
        }
        let n = buf.len();
        for (i, b) in buf.iter().enumerate() {
            if *b == b'\n' {
                index.starts.push(line_start);
                line_start = pos + i as u64 + 1;
            }
        }
        pos += n as u64;
        reader.consume(n);
    }
    index.end = line_start;
    Ok(index)
}

impl FileTranscripts {
    fn path(&self, namespace: &str, key: &str) -> PathBuf {
        self.root
            .join(encode(namespace))
            .join(format!("{}.jsonl", encode(key)))
    }

    /// Runs `f` on the file's loaded index while holding the file's lock.
    async fn with<T: Send + 'static>(
        &self,
        namespace: &str,
        key: &str,
        f: impl FnOnce(&Path, &mut Index) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, StoreError> {
        let path = self.path(namespace, key);
        let entry = self
            .files
            .lock()
            .unwrap()
            .entry(path.clone())
            .or_default()
            .clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = entry.lock().unwrap();
            if guard.is_none() {
                *guard = Some(load(&path)?);
            }
            f(&path, guard.as_mut().unwrap())
        })
        .await
        .map_err(other)?
    }
}

fn append_lines(path: &Path, index: &mut Index, lines: &[String]) -> Result<u64, StoreError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(other)?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .map_err(other)?;
    // Drops an unterminated tail left by an interrupted append.
    if file.metadata().map_err(other)?.len() != index.end {
        file.set_len(index.end).map_err(other)?;
    }
    let mut buf = Vec::new();
    let mut starts = Vec::with_capacity(lines.len());
    for line in lines {
        starts.push(index.end + buf.len() as u64);
        buf.extend_from_slice(line.as_bytes());
        buf.push(b'\n');
    }
    let written = file
        .seek(SeekFrom::Start(index.end))
        .and_then(|_| file.write_all(&buf))
        .and_then(|_| file.sync_data());
    if let Err(e) = written {
        let _ = file.set_len(index.end);
        return Err(other(e));
    }
    index.starts.extend(starts);
    index.end += buf.len() as u64;
    Ok(index.starts.len() as u64)
}

fn read_lines(
    path: &Path,
    index: &Index,
    offset: u64,
    max_units: u64,
) -> Result<TranscriptPage, StoreError> {
    let total = index.starts.len() as u64;
    if offset >= total {
        return Ok(fill_page([], offset, total, max_units));
    }
    let mut file = File::open(path).map_err(other)?;
    let start = index.starts[offset as usize];
    file.seek(SeekFrom::Start(start)).map_err(other)?;
    let mut reader = BufReader::new(file.take(index.end - start));
    let mut error = None;
    let lines = std::iter::from_fn(|| {
        let mut buf = Vec::new();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => None,
            Ok(_) => {
                buf.pop();
                match String::from_utf8(buf) {
                    Ok(s) => Some(s),
                    Err(e) => {
                        error = Some(other(e));
                        None
                    }
                }
            }
            Err(e) => {
                error = Some(other(e));
                None
            }
        }
    });
    let page = fill_page(lines, offset, total, max_units);
    match error {
        Some(e) => Err(e),
        None => Ok(page),
    }
}

#[async_trait]
impl TranscriptStore for FileTranscripts {
    async fn append(
        &self,
        namespace: &str,
        key: &str,
        lines: &[String],
    ) -> Result<u64, StoreError> {
        check_lines(lines)?;
        let lines = lines.to_vec();
        self.with(namespace, key, move |path, index| {
            if lines.is_empty() {
                return Ok(index.starts.len() as u64);
            }
            append_lines(path, index, &lines)
        })
        .await
    }

    async fn read(
        &self,
        namespace: &str,
        key: &str,
        offset: u64,
        max_units: u64,
    ) -> Result<TranscriptPage, StoreError> {
        self.with(namespace, key, move |path, index| {
            read_lines(path, index, offset, max_units)
        })
        .await
    }

    async fn count(&self, namespace: &str, key: &str) -> Result<u64, StoreError> {
        self.with(namespace, key, |_, index| Ok(index.starts.len() as u64))
            .await
    }

    async fn delete(&self, namespace: &str, key: &str) -> Result<(), StoreError> {
        self.with(namespace, key, |path, index| {
            match std::fs::remove_file(path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(other(e)),
            }
            *index = Index::default();
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh_root() -> PathBuf {
        std::env::current_dir()
            .unwrap()
            .join("target-test-db")
            .join(format!("t-{}", uuid::Uuid::new_v4()))
    }

    ws_store::transcript_contract_tests!(crate::file_transcripts(fresh_root()));

    #[tokio::test]
    async fn persists_and_ignores_an_unterminated_tail() {
        let root = fresh_root();
        let path = {
            let t = file_transcripts(&root);
            t.append("ns", "k", &["a".into(), "b".into()])
                .await
                .unwrap();
            t.path("ns", "k")
        };
        // An append interrupted by a crash.
        OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"{\"partial")
            .unwrap();
        let t = file_transcripts(&root);
        assert_eq!(t.count("ns", "k").await.unwrap(), 2);
        assert_eq!(t.append("ns", "k", &["c".into()]).await.unwrap(), 3);
        let page = t.read("ns", "k", 0, 1 << 20).await.unwrap();
        assert_eq!(page.lines, ["a", "b", "c"]);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "a\nb\nc\n");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn encodes_names_into_safe_paths() {
        assert_eq!(encode("a.b:c-d_e"), "a%2Eb%3Ac-d_e");
        assert_eq!(encode(".."), "%2E%2E");
    }
}
