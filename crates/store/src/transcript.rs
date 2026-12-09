//! Append-only line logs, one per workspace session (the agent's transcript).

use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;

use crate::js::len16;
use crate::StoreError;

/// Lines read from a transcript and where the next read starts.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TranscriptPage {
    pub lines: Vec<String>,
    pub next_offset: u64,
    pub more: bool,
}

/// A line log per `(namespace, key)`. Lines are single lines of text (no `\n`).
#[async_trait]
pub trait TranscriptStore: Send + Sync {
    /// Appends `lines` as one contiguous run: concurrent appends to the same
    /// log never interleave and none is lost. Returns the new line count.
    async fn append(&self, namespace: &str, key: &str, lines: &[String])
        -> Result<u64, StoreError>;
    /// Lines from line `offset`. Stops before the lines exceed `max_units`
    /// UTF-16 code units, but returns at least one line when any remain.
    async fn read(
        &self,
        namespace: &str,
        key: &str,
        offset: u64,
        max_units: u64,
    ) -> Result<TranscriptPage, StoreError>;
    /// Number of lines in the log (0 when it does not exist).
    async fn count(&self, namespace: &str, key: &str) -> Result<u64, StoreError>;
    /// Removes the log; a missing log is not an error.
    async fn delete(&self, namespace: &str, key: &str) -> Result<(), StoreError>;
}

/// Rejects lines a line-oriented log cannot hold.
pub fn check_lines(lines: &[String]) -> Result<(), StoreError> {
    if lines.iter().any(|l| l.contains('\n') || l.contains('\r')) {
        return Err(StoreError::Other(
            "Transcript lines must not contain line breaks".into(),
        ));
    }
    Ok(())
}

/// Collects lines numbered from `offset` into a page within `max_units`.
/// `total` is the log's line count.
pub fn fill_page(
    lines: impl IntoIterator<Item = String>,
    offset: u64,
    total: u64,
    max_units: u64,
) -> TranscriptPage {
    let mut page = TranscriptPage {
        lines: vec![],
        next_offset: offset,
        more: false,
    };
    let mut units = 0u64;
    for line in lines {
        let n = len16(&line) as u64;
        if !page.lines.is_empty() && units + n > max_units {
            break;
        }
        units += n;
        page.lines.push(line);
        page.next_offset += 1;
    }
    page.more = page.next_offset < total;
    page
}

/// In-memory transcripts.
#[derive(Default)]
pub struct MemoryTranscripts {
    logs: Mutex<HashMap<(String, String), Vec<String>>>,
}

pub fn memory_transcripts() -> MemoryTranscripts {
    MemoryTranscripts::default()
}

fn id(namespace: &str, key: &str) -> (String, String) {
    (namespace.to_string(), key.to_string())
}

#[async_trait]
impl TranscriptStore for MemoryTranscripts {
    async fn append(
        &self,
        namespace: &str,
        key: &str,
        lines: &[String],
    ) -> Result<u64, StoreError> {
        check_lines(lines)?;
        let mut logs = self.logs.lock().unwrap();
        if lines.is_empty() {
            return Ok(logs.get(&id(namespace, key)).map_or(0, |l| l.len() as u64));
        }
        let log = logs.entry(id(namespace, key)).or_default();
        log.extend_from_slice(lines);
        Ok(log.len() as u64)
    }

    async fn read(
        &self,
        namespace: &str,
        key: &str,
        offset: u64,
        max_units: u64,
    ) -> Result<TranscriptPage, StoreError> {
        let logs = self.logs.lock().unwrap();
        let log = logs.get(&id(namespace, key)).map_or(&[][..], |l| &l[..]);
        let from = (offset as usize).min(log.len());
        Ok(fill_page(
            log[from..].iter().cloned(),
            offset,
            log.len() as u64,
            max_units,
        ))
    }

    async fn count(&self, namespace: &str, key: &str) -> Result<u64, StoreError> {
        let logs = self.logs.lock().unwrap();
        Ok(logs.get(&id(namespace, key)).map_or(0, |l| l.len() as u64))
    }

    async fn delete(&self, namespace: &str, key: &str) -> Result<(), StoreError> {
        self.logs.lock().unwrap().remove(&id(namespace, key));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    crate::transcript_contract_tests!(crate::memory_transcripts());
}
