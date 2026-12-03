import { relativeTime } from "../lib/format.js";

export const RelativeTime = ({ iso }: { iso: string }) => (
  <span title={iso}>
    {relativeTime(iso)}
    <span className="muted"> · {new Date(iso).toLocaleString()}</span>
  </span>
);
