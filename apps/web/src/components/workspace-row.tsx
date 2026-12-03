import type { WorkspaceSummary } from "@workspaces/contract";
import { relativeTime } from "../lib/format.js";
import { href } from "../lib/router.js";
import { LabelChips } from "./label-chips.js";
import { Link } from "./link.js";
import { StatusDot } from "./status-dot.js";

export const WorkspaceRow = ({ ns, w }: { ns: string; w: WorkspaceSummary }) => (
  <Link to={href(`/w/${encodeURIComponent(w.key)}`, ns)}>
    <span className="row">
      <StatusDot state={w.state} />
      <span className="row-main">
        <span className="mono key">{w.key}</span>
        <LabelChips labels={w.labels} />
      </span>
      <span className="row-meta muted">
        <span title={w.lastActiveAt}>active {relativeTime(w.lastActiveAt)}</span>
        <span title={w.expiresAt}>expires {relativeTime(w.expiresAt)}</span>
      </span>
    </span>
  </Link>
);
