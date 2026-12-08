import { LATENCY_BOUNDS_MS, type Latency } from "@workspaces/contract";
import { formatAic, formatDuration } from "../lib/format.js";

export type Part = {
  value: number;
  className: string;
};

/** A horizontal bar whose filled share is `value / max`. Geometry lives in SVG attributes. */
export const Bar = ({
  value,
  max,
  className = "seg-0",
}: {
  value: number;
  max: number;
  className?: string;
}) => (
  <svg className="bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
    <rect className="bar-track" width="100" height="6" rx="3" />
    <rect className={className} width={max > 0 ? (100 * value) / max : 0} height="6" rx="3" />
  </svg>
);

/** Stacked parts; the whole bar spans `total / max` of the width. */
export const StackBar = ({
  parts,
  max,
  title,
}: {
  parts: Part[];
  max?: number;
  title?: string;
}) => {
  const total = parts.reduce((n, p) => n + Math.max(0, p.value), 0);
  const scale = total > 0 ? (100 * (max ? total / max : 1)) / total : 0;
  let x = 0;
  return (
    <svg
      className="bar"
      viewBox="0 0 100 6"
      preserveAspectRatio="none"
      role="img"
      aria-label={title}
    >
      {title ? <title>{title}</title> : null}
      <rect className="bar-track" width="100" height="6" rx="3" />
      {parts.map((p) => {
        const w = Math.max(0, p.value) * scale;
        const rect = <rect key={p.className} className={p.className} x={x} width={w} height="6" />;
        x += w;
        return rect;
      })}
    </svg>
  );
};

/** AIC per message as a polyline with a filled area. */
export const Sparkline = ({ values }: { values: number[] }) => {
  if (values.length < 2) {
    return null;
  }
  const max = Math.max(...values) || 1;
  const step = 100 / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(2)},${(22 - (v / max) * 20).toFixed(2)}`);
  return (
    <svg
      className="spark"
      viewBox="0 0 100 24"
      preserveAspectRatio="none"
      role="img"
      aria-label={`AI credits per message: ${values.map(formatAic).join(", ")}`}
    >
      <polygon className="spark-area" points={`0,24 ${pts.join(" ")} 100,24`} />
      <polyline className="spark-line" points={pts.join(" ")} />
    </svg>
  );
};

const AXIS = [
  ".25s",
  ".5s",
  "1s",
  "2s",
  "3s",
  "5s",
  "8s",
  "13s",
  "21s",
  "34s",
  "55s",
  ">55s",
];

/** Vertical bars over the fixed latency buckets. */
export const LatencyChart = ({ latency }: { latency: Latency }) => {
  const max = Math.max(...latency.buckets, 1);
  const slot = 40;
  const h = 120;
  return (
    <svg
      className="hist"
      viewBox={`0 0 ${slot * AXIS.length} ${h + 34}`}
      role="img"
      aria-label={`${latency.count} LLM calls; p50 ${formatDuration(latency.p50Ms)}, p95 ${formatDuration(latency.p95Ms)}, max ${formatDuration(latency.maxMs)}. Buckets up to ${LATENCY_BOUNDS_MS.join(", ")} ms: ${latency.buckets.join(", ")}`}
    >
      {AXIS.map((label, i) => {
        const n = latency.buckets[i] ?? 0;
        const bh = (n / max) * h;
        const x = i * slot;
        return (
          <g key={label}>
            <rect
              className="seg-1"
              x={x + 8}
              y={h + 12 - bh}
              width={slot - 16}
              height={bh}
              rx="2"
            />
            {n ? (
              <text className="hist-n" x={x + slot / 2} y={h + 8 - bh} textAnchor="middle">
                {n}
              </text>
            ) : null}
            <text className="hist-axis" x={x + slot / 2} y={h + 28} textAnchor="middle">
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};
