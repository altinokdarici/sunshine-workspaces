import type { WorkspaceState } from "@workspaces/contract";
import { stateTone } from "../lib/format.js";
import { StatusDot } from "./status-dot.js";

export const Badge = ({ state }: { state: WorkspaceState }) => (
  <span className={`pill tone-${stateTone(state)}`}>
    <StatusDot state={state} label={false} />
    {state}
  </span>
);
