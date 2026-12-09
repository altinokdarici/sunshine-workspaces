//! Time as JS does it: milliseconds since the epoch and ISO strings with
//! milliseconds and a `Z`.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use chrono::{DateTime, NaiveDate, SecondsFormat, Utc};

/// Returns the current time in epoch milliseconds.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

pub fn system_clock() -> Clock {
    Arc::new(|| Utc::now().timestamp_millis())
}

/// A clock tests can move.
#[derive(Clone)]
pub struct ManualClock(pub Arc<AtomicI64>);

impl ManualClock {
    pub fn at(iso: &str) -> Self {
        ManualClock(Arc::new(AtomicI64::new(parse(iso).expect("valid time"))))
    }
    pub fn set(&self, iso: &str) {
        self.0
            .store(parse(iso).expect("valid time"), Ordering::SeqCst);
    }
    pub fn advance(&self, ms: i64) {
        self.0.fetch_add(ms, Ordering::SeqCst);
    }
    pub fn clock(&self) -> Clock {
        let t = self.0.clone();
        Arc::new(move || t.load(Ordering::SeqCst))
    }
}

/// `new Date(ms).toISOString()`.
pub fn iso(ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms)
        .unwrap_or_default()
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// `Date.parse(s)` for ISO 8601 strings; `None` where JS gives NaN.
pub fn parse(s: &str) -> Option<i64> {
    if let Ok(t) = DateTime::parse_from_rfc3339(s) {
        return Some(t.timestamp_millis());
    }
    // Date-only forms are UTC in JS.
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis());
    }
    None
}

/// `Date.parse(s)` as an `f64` (NaN when invalid), for arithmetic that mirrors JS.
pub fn parse_f(s: &str) -> f64 {
    parse(s).map(|v| v as f64).unwrap_or(f64::NAN)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_iso() {
        let ms = parse("2026-01-01T00:00:00Z").unwrap();
        assert_eq!(iso(ms), "2026-01-01T00:00:00.000Z");
        assert_eq!(
            parse("2026-01-01T00:00:00.123+01:00").map(iso).unwrap(),
            "2025-12-31T23:00:00.123Z"
        );
        assert!(parse("nope").is_none());
    }
}
