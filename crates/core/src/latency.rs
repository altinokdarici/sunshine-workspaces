use crate::types::Latency;
use ws_store::js::round as js_round;

pub const LATENCY_BOUNDS_MS: [f64; 11] = [
    250.0, 500.0, 1000.0, 2000.0, 3000.0, 5000.0, 8000.0, 13000.0, 21000.0, 34000.0, 55000.0,
];

fn round(n: f64) -> f64 {
    js_round(n * 1000.0) / 1000.0
}

pub fn empty_latency() -> Latency {
    Latency {
        count: 0.0,
        sum_ms: 0.0,
        min_ms: 0.0,
        max_ms: 0.0,
        buckets: vec![0.0; LATENCY_BOUNDS_MS.len() + 1],
        p50_ms: 0.0,
        p95_ms: 0.0,
    }
}

/// The upper bound of the bucket holding the `q` quantile, clamped to
/// [min, max]; the overflow bucket returns max.
fn percentile(l: &Latency, q: f64) -> f64 {
    if l.count == 0.0 {
        return 0.0;
    }
    let rank = (q * l.count).ceil();
    let mut seen = 0.0;
    for (i, b) in l.buckets.iter().enumerate() {
        seen += b;
        if seen >= rank {
            return match LATENCY_BOUNDS_MS.get(i) {
                None => l.max_ms,
                Some(bound) => bound.max(l.min_ms).min(l.max_ms),
            };
        }
    }
    l.max_ms
}

fn with_percentiles(mut l: Latency) -> Latency {
    l.p50_ms = round(percentile(&l, 0.5));
    l.p95_ms = round(percentile(&l, 0.95));
    l
}

/// Returns `l` with one more observation.
pub fn observe(l: &Latency, ms: f64) -> Latency {
    let value = ms.max(0.0);
    let i = LATENCY_BOUNDS_MS
        .iter()
        .position(|b| value <= *b)
        .unwrap_or(LATENCY_BOUNDS_MS.len());
    let mut buckets = l.buckets.clone();
    if buckets.len() <= i {
        buckets.resize(i + 1, 0.0);
    }
    buckets[i] += 1.0;
    with_percentiles(Latency {
        count: l.count + 1.0,
        sum_ms: round(l.sum_ms + value),
        min_ms: if l.count != 0.0 {
            l.min_ms.min(value)
        } else {
            value
        },
        max_ms: if l.count != 0.0 {
            l.max_ms.max(value)
        } else {
            value
        },
        buckets,
        p50_ms: l.p50_ms,
        p95_ms: l.p95_ms,
    })
}

pub fn merge_latency(a: &Latency, b: &Latency) -> Latency {
    if b.count == 0.0 {
        return a.clone();
    }
    if a.count == 0.0 {
        return b.clone();
    }
    with_percentiles(Latency {
        count: a.count + b.count,
        sum_ms: round(a.sum_ms + b.sum_ms),
        min_ms: a.min_ms.min(b.min_ms),
        max_ms: a.max_ms.max(b.max_ms),
        buckets: a
            .buckets
            .iter()
            .enumerate()
            .map(|(i, n)| n + b.buckets.get(i).copied().unwrap_or(0.0))
            .collect(),
        p50_ms: 0.0,
        p95_ms: 0.0,
    })
}
