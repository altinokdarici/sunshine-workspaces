const DROP_TYPES = new Set([
  "hook.start",
  "hook.end",
  "session.binary_asset",
  "system.message",
]);
const DROP_KEYS = new Set([
  "encryptedContent",
  "encrypted_content",
  "reasoningOpaque",
  "signature",
  "transformedContent",
]);
const MAX_STRING = 32 * 1024;
const MAX_LINE = 1024 * 1024;
const MAX_DEPTH = 32;

const SECRETS: [
  RegExp,
  string,
][] = [
  [
    /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
    "[REDACTED]",
  ],
  [
    /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
    "[REDACTED]",
  ],
  [
    /\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    "$1$2[REDACTED]",
  ],
  [
    /\bsig=[^&\s"']+/gi,
    "sig=[REDACTED]",
  ],
];

const redactString = (s: string) => {
  let out = s;
  for (const [pattern, replacement] of SECRETS) {
    out = out.replace(pattern, replacement);
  }
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…[truncated]` : out;
};

const scrub = (value: unknown, depth: number): unknown => {
  if (typeof value === "string") {
    return redactString(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (depth >= MAX_DEPTH) {
    return "[truncated]";
  }
  if (Array.isArray(value)) {
    return value.map((v) => scrub(v, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!DROP_KEYS.has(k)) {
      out[k] = scrub(v, depth + 1);
    }
  }
  return out;
};

/**
 * Redacts one session-log line from a box. Returns undefined for lines to
 * drop: malformed JSON, non-objects, dropped types and `blockedType`.
 */
export const redactLine = (line: string, blockedType: string): string | undefined => {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (event === null || typeof event !== "object" || Array.isArray(event)) {
    return undefined;
  }
  const type = (
    event as {
      type?: unknown;
    }
  ).type;
  if (typeof type !== "string" || DROP_TYPES.has(type) || type === blockedType) {
    return undefined;
  }
  const out = JSON.stringify(scrub(event, 0));
  if (out.length <= MAX_LINE) {
    return out;
  }
  const id = (
    event as {
      id?: unknown;
    }
  ).id;
  return JSON.stringify({
    type,
    ...(typeof id === "string"
      ? {
          id,
        }
      : {}),
    data: {
      truncated: true,
    },
  });
};
