import type { WorkspaceState } from "@workspaces/contract";
import { dotVariant, stateTone } from "../lib/format.js";

export const StatusDot = ({ state, label = true }: { state: WorkspaceState; label?: boolean }) => (
  <span
    className={`dot dot-${dotVariant(state)} tone-${stateTone(state)}`}
    {...(label
      ? {
          role: "img",
          "aria-label": state,
          title: state,
        }
      : {
          "aria-hidden": true,
        })}
  />
);
