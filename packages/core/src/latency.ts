import { LATENCY_BOUNDS_MS, type Latency } from "@workspaces/contract";

const round = (n: number) => Math.round(n * 1000) / 1000;

export const emptyLatency = (): Latency => ({
  count: 0,
  sumMs: 0,
  minMs: 0,
  maxMs: 0,
  buckets: Array.from(
    {
      length: LATENCY_BOUNDS_MS.length + 1,
    },
    () => 0,
  ),
  p50Ms: 0,
  p95Ms: 0,
});

/**
 * The upper bound of the bucket holding the `q` quantile, clamped to
 * [min, max]; the overflow bucket returns max.
 */
export const percentile = (l: Latency, q: number) => {
  if (!l.count) {
    return 0;
  }
  const rank = Math.ceil(q * l.count);
  let seen = 0;
  for (let i = 0; i < l.buckets.length; i++) {
    seen += l.buckets[i] ?? 0;
    if (seen >= rank) {
      const bound = LATENCY_BOUNDS_MS[i];
      return bound === undefined ? l.maxMs : Math.min(Math.max(bound, l.minMs), l.maxMs);
    }
  }
  return l.maxMs;
};

const withPercentiles = (l: Latency): Latency => ({
  ...l,
  p50Ms: round(percentile(l, 0.5)),
  p95Ms: round(percentile(l, 0.95)),
});

/** Returns `l` with one more observation. */
export const observe = (l: Latency, ms: number): Latency => {
  const value = Math.max(0, ms);
  const index = LATENCY_BOUNDS_MS.findIndex((bound) => value <= bound);
  const buckets = [
    ...l.buckets,
  ];
  const i = index === -1 ? LATENCY_BOUNDS_MS.length : index;
  buckets[i] = (buckets[i] ?? 0) + 1;
  return withPercentiles({
    ...l,
    count: l.count + 1,
    sumMs: round(l.sumMs + value),
    minMs: l.count ? Math.min(l.minMs, value) : value,
    maxMs: l.count ? Math.max(l.maxMs, value) : value,
    buckets,
  });
};

export const mergeLatency = (a: Latency, b: Latency): Latency => {
  if (!b.count) {
    return a;
  }
  if (!a.count) {
    return b;
  }
  return withPercentiles({
    count: a.count + b.count,
    sumMs: round(a.sumMs + b.sumMs),
    minMs: Math.min(a.minMs, b.minMs),
    maxMs: Math.max(a.maxMs, b.maxMs),
    buckets: a.buckets.map((n, i) => n + (b.buckets[i] ?? 0)),
    p50Ms: 0,
    p95Ms: 0,
  });
};
