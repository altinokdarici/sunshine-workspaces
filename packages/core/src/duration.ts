const pattern = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** Milliseconds in an ISO 8601 duration made of days and time parts. */
export const durationMs = (duration: string): number => {
  const match = pattern.exec(duration);
  if (!match) {
    throw new Error(`Unsupported duration '${duration}'`);
  }
  const [, d = "0", h = "0", m = "0", s = "0"] = match;
  return ((Number(d) * 24 + Number(h)) * 60 + Number(m)) * 60_000 + Number(s) * 1000;
};
