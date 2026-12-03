import type { WorkspaceState } from "@workspaces/contract";
import { stateTone } from "../lib/format.js";

export const StatusDot = ({ state }: { state: WorkspaceState }) => (
  <span className={`dot tone-${stateTone(state)}`} title={state} role="img" aria-label={state} />
);
