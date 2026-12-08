import type { Labels, WorkspaceState } from "@workspaces/contract";

export type Tone = "ok" | "running" | "queued" | "fail" | "warn" | "dropped";

const toneByState: Record<WorkspaceState, Tone> = {
  ready: "ok",
  running: "running",
  creating: "running",
  hibernated: "queued",
  hibernating: "running",
  resuming: "running",
  deleting: "warn",
  failed: "fail",
};

export const stateTone = (state: WorkspaceState): Tone => toneByState[state] ?? "queued";

/** States that will change on their own soon, so the list polls faster. */
export const isTransient = (state: WorkspaceState) =>
  state === "creating" ||
  state === "running" ||
  state === "deleting" ||
  state === "hibernating" ||
  state === "resuming";

export const pollDelay = (states: WorkspaceState[]) => (states.some(isTransient) ? 5_000 : 20_000);

const units: [
  Intl.RelativeTimeFormatUnit,
  number,
][] = [
  [
    "year",
    365 * 86_400_000,
  ],
  [
    "month",
    30 * 86_400_000,
  ],
  [
    "week",
    7 * 86_400_000,
  ],
  [
    "day",
    86_400_000,
  ],
  [
    "hour",
    3_600_000,
  ],
  [
    "minute",
    60_000,
  ],
];

/** "in 3 days", "5 minutes ago", "just now". */
export const relativeTime = (iso: string, now = Date.now()) => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const diff = ms - now;
  if (Math.abs(diff) < 45_000) {
    return "just now";
  }
  const rtf = new Intl.RelativeTimeFormat("en", {
    numeric: "auto",
  });
  for (const [unit, size] of units) {
    if (Math.abs(diff) >= size || unit === "minute") {
      return rtf.format(Math.round(diff / size), unit);
    }
  }
  return iso;
};

export type ListFilter = {
  q?: string;
  state?: string;
  cursor?: string;
};

/** Query string for GET /namespaces/{ns}/workspaces. */
export const listQuery = (filter: ListFilter) => {
  const params = new URLSearchParams();
  if (filter.q?.trim()) {
    params.set("prefix", filter.q.trim());
  }
  if (filter.state) {
    params.set("state", filter.state);
  }
  if (filter.cursor) {
    params.set("cursor", filter.cursor);
  }
  const s = params.toString();
  return s ? `?${s}` : "";
};

/** Parses "a=1, b=2" (comma or newline separated) into labels. */
export const parseLabels = (text: string): Labels | string => {
  const labels: Labels = {};
  for (const part of text.split(/[,\n]/)) {
    const item = part.trim();
    if (!item) {
      continue;
    }
    const eq = item.indexOf("=");
    if (eq <= 0) {
      return `Invalid label "${item}", expected name=value`;
    }
    labels[item.slice(0, eq).trim()] = item.slice(eq + 1).trim();
  }
  return labels;
};

export const formatLabels = (labels: Labels) =>
  Object.entries(labels)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

const shortUnits: [
  string,
  number,
][] = [
  [
    "y",
    365 * 86_400_000,
  ],
  [
    "mo",
    30 * 86_400_000,
  ],
  [
    "d",
    86_400_000,
  ],
  [
    "h",
    3_600_000,
  ],
  [
    "m",
    60_000,
  ],
];

/** Compact relative time: "5m ago", "in 14d", "now". */
export const shortRelative = (iso: string, now = Date.now()) => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const diff = ms - now;
  const abs = Math.abs(diff);
  if (abs < 60_000) {
    return "now";
  }
  const [unit, size] = shortUnits.find(([, s]) => abs >= s) ?? [
    "m",
    60_000,
  ];
  const n = `${Math.floor(abs / size)}${unit}`;
  return diff < 0 ? `${n} ago` : `in ${n}`;
};

/** Shape of the status dot: pulsing, hollow (idle) or square (closing). */
export const dotVariant = (state: WorkspaceState) =>
  state === "running" || state === "creating" || state === "hibernating" || state === "resuming"
    ? "live"
    : state === "hibernated"
      ? "hollow"
      : state === "deleting"
        ? "closed"
        : "solid";

export const isActive = (state: WorkspaceState) =>
  state === "ready" || state === "running" || state === "creating";
