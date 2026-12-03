import type { WorkspaceState } from "@workspaces/contract";
import { stateTone } from "../lib/format.js";

export const Badge = ({ state }: { state: WorkspaceState }) => (
  <span className={`badge tone-${stateTone(state)}`}>
    <span className="dot" />
    {state}
  </span>
);
