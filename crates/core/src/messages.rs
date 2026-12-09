use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use rand::RngCore;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use ws_store::js::stringify;

use crate::lifecycle::touch;
use crate::redact::redact_line;
use crate::store::{Store, Versioned, WorkspaceListOptions};
use crate::time::{iso, parse_f, Clock};
use crate::types::{
    Message, MessageList, MessageResult, MessageStatus, MessageTimings, SessionPage,
};
use crate::usage::{build_usage, parse_event, SessionEvent};
use crate::{err, new_id, notify, CoreResult, Ctx, ErrorKind, MessageFinished, Observer};

pub const TURN_EVENT: &str = "workspaces.turn";
pub const LOST_PREFIX: &str = "lost:";
const LOST_ERROR: &str = "lost: the agent stopped responding";
const READ_BUDGET: f64 = 2.0 * 1024.0 * 1024.0;

/// A new random box token and the hash stored on the workspace record.
pub fn new_box_token() -> (String, String) {
    let mut b = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut b);
    let token = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b);
    let hash = hash_token(&token);
    (token, hash)
}

fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

fn span(from: Option<&str>, to: Option<&str>) -> Option<f64> {
    match (from, to) {
        (Some(f), Some(t)) if !f.is_empty() && !t.is_empty() => {
            Some((parse_f(t) - parse_f(f)).max(0.0))
        }
        _ => None,
    }
}

pub fn timings_of(m: &Message) -> MessageTimings {
    MessageTimings {
        queue_ms: span(Some(&m.created_at), m.started_at.as_deref()),
        run_ms: span(m.started_at.as_deref(), m.finished_at.as_deref()),
        wall_ms: span(Some(&m.created_at), m.finished_at.as_deref()),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Accepted {
    pub accepted: usize,
}

pub type OnQueued = Arc<dyn Fn(&str, &str) + Send + Sync>;

pub struct MessagesDeps {
    pub store: Store,
    pub now: Clock,
    pub poll_interval_ms: u64,
    pub lost_after_ms: i64,
    pub on_queued: Option<OnQueued>,
    pub observer: Arc<dyn Observer>,
}

#[derive(Clone)]
pub struct Messages(Arc<MessagesDeps>);

impl Messages {
    pub fn new(d: MessagesDeps) -> Self {
        Messages(Arc::new(d))
    }

    fn store(&self) -> &Store {
        &self.0.store
    }

    fn now_iso(&self) -> String {
        iso((self.0.now)())
    }

    async fn exists(&self, ns: &str, key: &str) -> CoreResult<bool> {
        Ok(self.store().get_workspace(ns, key).await?.is_some())
    }

    /// Returns the running message, or claims the oldest queued one.
    async fn claim(&self, ns: &str, key: &str) -> CoreResult<Option<Message>> {
        loop {
            let all = self.store().list_messages(ns, key).await?;
            if let Some(r) = all
                .iter()
                .find(|m| m.value.status == MessageStatus::Running)
            {
                return Ok(Some(r.value.clone()));
            }
            let Some(queued) = all
                .into_iter()
                .find(|m| m.value.status == MessageStatus::Queued)
            else {
                return Ok(None);
            };
            let at = self.now_iso();
            let mut m = queued.value;
            m.status = MessageStatus::Running;
            m.started_at = Some(at.clone());
            m.heartbeat_at = Some(at.clone());
            m.session_offset = Some(self.store().count_session(ns, key).await?);
            if self
                .store()
                .update_message(ns, key, &m, &queued.etag)
                .await?
            {
                // Starts the turn in the session log, before any of the agent's events for it.
                let marker = json!({ "type": TURN_EVENT, "messageId": m.id, "ts": at });
                self.store()
                    .append_session(ns, key, &[stringify(&marker)])
                    .await?;
                return Ok(Some(m));
            }
        }
    }

    /// The session events of a message: the lines after its turn marker, up to the next one.
    async fn events_of(&self, ns: &str, key: &str, m: &Message) -> CoreResult<Vec<SessionEvent>> {
        let Some(mut offset) = m.session_offset else {
            return Ok(vec![]);
        };
        let mut events = vec![];
        let mut in_turn = false;
        loop {
            let page = self
                .store()
                .read_session(ns, key, offset, READ_BUDGET)
                .await?;
            for line in &page.lines {
                let Some(event) = parse_event(line) else {
                    continue;
                };
                if event["type"] == TURN_EVENT {
                    if in_turn {
                        return Ok(events);
                    }
                    in_turn = event.get("messageId").and_then(|v| v.as_str()) == Some(&m.id);
                } else if in_turn {
                    events.push(event);
                }
            }
            if !page.more {
                return Ok(events);
            }
            offset = page.next_offset;
        }
    }

    /// `m` finished: adds its timings and usage.
    async fn finish(
        &self,
        ns: &str,
        key: &str,
        mut m: Message,
    ) -> CoreResult<(Message, Vec<SessionEvent>)> {
        let events = self.events_of(ns, key, &m).await?;
        m.timings = Some(timings_of(&m));
        if let Some(u) = build_usage(&events) {
            m.usage = Some(u);
        }
        Ok((m, events))
    }

    fn finished(&self, ns: &str, key: &str, m: &Message, events: &[SessionEvent]) {
        let wire = m.wire();
        notify(|| {
            self.0.observer.message_finished(&MessageFinished {
                namespace: ns,
                key,
                message: &wire,
                events,
            })
        });
    }

    pub async fn send(&self, _ctx: &Ctx, ns: &str, key: &str, text: &str) -> CoreResult<Message> {
        if !self.exists(ns, key).await? {
            return err(ErrorKind::NotFound, format!("Workspace '{key}' not found"));
        }
        let at = (self.0.now)();
        let m = Message {
            id: new_id(at),
            text: text.into(),
            status: MessageStatus::Queued,
            created_at: iso(at),
            started_at: None,
            heartbeat_at: None,
            session_offset: None,
            answer: None,
            error: None,
            finished_at: None,
            timings: None,
            usage: None,
        };
        if !self.store().create_message(ns, key, &m).await? {
            return err(ErrorKind::Conflict, "Message id collision; retry");
        }
        // Changes the workspace etag, so a concurrent idle-hibernate check can't miss this message.
        touch(self.store(), &self.0.now, ns, key).await?;
        if let Some(f) = &self.0.on_queued {
            f(ns, key);
        }
        Ok(m.wire())
    }

    pub async fn list(&self, _ctx: &Ctx, ns: &str, key: &str) -> CoreResult<MessageList> {
        if !self.exists(ns, key).await? {
            return err(ErrorKind::NotFound, format!("Workspace '{key}' not found"));
        }
        let items = self.store().list_messages(ns, key).await?;
        Ok(MessageList {
            items: items.into_iter().map(|m| m.value.wire()).collect(),
        })
    }

    /// Checks a box token against the hash on the workspace record.
    pub async fn authorize(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        token: Option<&str>,
    ) -> CoreResult<()> {
        let w = self.store().get_workspace(ns, key).await?;
        let token = token.filter(|t| !t.is_empty());
        let (Some(token), Some(w)) = (token, w) else {
            return err(ErrorKind::Unauthorized, "Invalid box token");
        };
        if !w
            .value
            .token_hash
            .as_deref()
            .is_some_and(|h| token_matches(token, h))
        {
            return err(ErrorKind::Unauthorized, "Invalid box token");
        }
        if !w.value.rotate_hashes.is_empty() {
            // The host has the new token, so the old ones can't be exchanged any more.
            let mut next = w.value.clone();
            next.rotate_hashes.clear();
            self.store().update_workspace(ns, &next, &w.etag).await?;
        }
        Ok(())
    }

    /// Exchanges a box token captured before a memory-snapshot resume for a new
    /// one. Only tokens listed in `rotate_hashes` qualify.
    pub async fn rotate_token(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        token: Option<&str>,
    ) -> CoreResult<String> {
        let token = token.filter(|t| !t.is_empty());
        loop {
            let w = self.store().get_workspace(ns, key).await?;
            let (Some(token), Some(w)) = (token, w) else {
                return err(ErrorKind::Unauthorized, "Invalid box token");
            };
            if !w
                .value
                .rotate_hashes
                .iter()
                .any(|h| token_matches(token, h))
            {
                return err(ErrorKind::Unauthorized, "Invalid box token");
            }
            let (fresh, hash) = new_box_token();
            let mut next = w.value.clone();
            next.token_hash = Some(hash);
            if self.store().update_workspace(ns, &next, &w.etag).await? {
                return Ok(fresh);
            }
        }
    }

    /// Sets (or with `None`, clears) the agent host's hold on hibernate.
    pub async fn hold_hibernate(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        reason: Option<String>,
    ) -> CoreResult<()> {
        loop {
            let Some(w) = self.store().get_workspace(ns, key).await? else {
                return err(ErrorKind::NotFound, format!("Workspace '{key}' not found"));
            };
            if w.value.hibernate_hold == reason {
                return Ok(());
            }
            let mut next = w.value.clone();
            next.hibernate_hold = reason.clone();
            if self.store().update_workspace(ns, &next, &w.etag).await? {
                return Ok(());
            }
        }
    }

    /// Long-poll for the agent host: the running message if there is one (so a
    /// restarted host resumes it), else the oldest queued message claimed as
    /// running. `None` once `wait_ms` passes. Cancelled by dropping the future.
    pub async fn next(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        wait_ms: u64,
    ) -> CoreResult<Option<Message>> {
        let deadline = Instant::now() + Duration::from_millis(wait_ms);
        loop {
            if let Some(m) = self.claim(ns, key).await? {
                return Ok(Some(m.wire()));
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            tokio::time::sleep(left.min(Duration::from_millis(self.0.poll_interval_ms))).await;
        }
    }

    /// Appends the box's session-log lines, redacted. Turn markers from the box are dropped.
    pub async fn append_events(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        lines: &[String],
    ) -> CoreResult<Accepted> {
        if !self.exists(ns, key).await? {
            return err(ErrorKind::NotFound, format!("Workspace '{key}' not found"));
        }
        let kept: Vec<String> = lines
            .iter()
            .filter_map(|l| redact_line(l, TURN_EVENT))
            .collect();
        self.store().append_session(ns, key, &kept).await?;
        Ok(Accepted {
            accepted: kept.len(),
        })
    }

    /// Up to 2 MiB of the session log from line `offset`.
    pub async fn session(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        offset: f64,
    ) -> CoreResult<SessionPage> {
        if !self.exists(ns, key).await? {
            return err(ErrorKind::NotFound, format!("Workspace '{key}' not found"));
        }
        let r = self
            .store()
            .read_session(ns, key, offset, READ_BUDGET)
            .await?;
        Ok(SessionPage {
            lines: r.lines,
            next_offset: r.next_offset,
            more: r.more,
        })
    }

    /// The agent host is still working on a running message.
    pub async fn heartbeat(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        id: &str,
    ) -> CoreResult<Message> {
        loop {
            let Some(existing) = self.store().get_message(ns, key, id).await? else {
                return err(ErrorKind::NotFound, format!("Message '{id}' not found"));
            };
            if existing.value.status != MessageStatus::Running {
                return err(
                    ErrorKind::Conflict,
                    format!(
                        "Message '{id}' is {}, not running",
                        existing.value.status.as_str()
                    ),
                );
            }
            let mut m = existing.value;
            m.heartbeat_at = Some(self.now_iso());
            if self
                .store()
                .update_message(ns, key, &m, &existing.etag)
                .await?
            {
                return Ok(m.wire());
            }
        }
    }

    /// Fails running messages with no heartbeat for `lost_after_ms`: the agent
    /// host died (and its agent with it). Returns how many were failed.
    pub async fn sweep_lost(&self, _ctx: &Ctx, namespaces: &[String]) -> CoreResult<u64> {
        let cutoff = ((self.0.now)() - self.0.lost_after_ms) as f64;
        let mut failed = 0;
        for ns in namespaces {
            let mut after: Option<String> = None;
            loop {
                let page = self
                    .store()
                    .list_workspaces(
                        ns,
                        &WorkspaceListOptions {
                            after: after.clone(),
                            limit: 100,
                            ..Default::default()
                        },
                    )
                    .await?;
                for w in &page {
                    for Versioned { value, etag } in self.store().list_messages(ns, &w.key).await? {
                        let seen = parse_f(
                            value
                                .heartbeat_at
                                .as_deref()
                                .or(value.started_at.as_deref())
                                .unwrap_or(&value.created_at),
                        );
                        if value.status != MessageStatus::Running || seen > cutoff {
                            continue;
                        }
                        let mut m = value;
                        m.status = MessageStatus::Failed;
                        m.error = Some(LOST_ERROR.into());
                        m.finished_at = Some(self.now_iso());
                        let (m, events) = self.finish(ns, &w.key, m).await?;
                        if self.store().update_message(ns, &w.key, &m, &etag).await? {
                            failed += 1;
                            self.finished(ns, &w.key, &m, &events);
                        }
                    }
                }
                after = page.last().map(|w| w.key.clone());
                if page.len() < 100 {
                    break;
                }
            }
        }
        Ok(failed)
    }

    pub async fn complete(
        &self,
        _ctx: &Ctx,
        ns: &str,
        key: &str,
        id: &str,
        result: &MessageResult,
    ) -> CoreResult<Message> {
        let Some(existing) = self.store().get_message(ns, key, id).await? else {
            return err(ErrorKind::NotFound, format!("Message '{id}' not found"));
        };
        let e = &existing.value;
        // A retried post of the same result (e.g. the first reply was lost) succeeds again.
        let same = match result {
            MessageResult::Answer { answer } => {
                e.status == MessageStatus::Done && e.answer.as_ref() == Some(answer)
            }
            MessageResult::Error { error } => {
                e.status == MessageStatus::Failed && e.error.as_ref() == Some(error)
            }
        };
        if same {
            return Ok(e.wire());
        }
        if e.status != MessageStatus::Running {
            return err(
                ErrorKind::Conflict,
                format!("Message '{id}' is {}, not running", e.status.as_str()),
            );
        }
        let mut m = existing.value.clone();
        match result {
            MessageResult::Answer { answer } => {
                m.status = MessageStatus::Done;
                m.answer = Some(answer.clone());
            }
            MessageResult::Error { error } => {
                m.status = MessageStatus::Failed;
                m.error = Some(error.clone());
            }
        }
        m.finished_at = Some(self.now_iso());
        let (m, events) = self.finish(ns, key, m).await?;
        if !self
            .store()
            .update_message(ns, key, &m, &existing.etag)
            .await?
        {
            return err(
                ErrorKind::Conflict,
                format!("Message '{id}' was modified concurrently"),
            );
        }
        touch(self.store(), &self.0.now, ns, key).await?;
        self.finished(ns, key, &m, &events);
        Ok(m.wire())
    }
}

/// `Buffer.from(hex, "hex")`: decodes leading hex pairs, stopping at the first invalid one.
fn token_matches(token: &str, expected: &str) -> bool {
    let a = hex::decode(hash_token(token)).unwrap_or_default();
    let b = hex_prefix_decode(expected);
    a.len() == b.len() && bool::from(a.ct_eq(&b))
}

fn hex_prefix_decode(s: &str) -> Vec<u8> {
    let b = s.as_bytes();
    let mut out = vec![];
    for pair in b.chunks(2) {
        if pair.len() < 2 {
            break;
        }
        match u8::from_str_radix(std::str::from_utf8(pair).unwrap_or("zz"), 16) {
            Ok(v) => out.push(v),
            Err(_) => break,
        }
    }
    out
}
