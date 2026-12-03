import type { WorkspaceState } from "@workspaces/contract";
import type { ReactNode } from "react";
import { stateTone } from "./format.js";
import { onLinkClick } from "./router.js";

export const icons = {
  refresh: "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5",
  plus: "M12 5v14M5 12h14",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
  box: "M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  alert:
    "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  back: "M15 18l-6-6 6-6",
};

export const Icon = ({ name, size = 16 }: { name: keyof typeof icons; size?: number }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={icons[name]} />
  </svg>
);

export const Link = ({
  to,
  className,
  children,
}: {
  to: string;
  className?: string;
  children: ReactNode;
}) => (
  <a href={to} className={className} onClick={onLinkClick(to)}>
    {children}
  </a>
);

export const Badge = ({ state }: { state: WorkspaceState }) => (
  <span className={`badge tone-${stateTone(state)}`}>
    <span className="dot" />
    {state}
  </span>
);

export const StatusDot = ({ state }: { state: WorkspaceState }) => (
  <span className={`dot tone-${stateTone(state)}`} title={state} role="img" aria-label={state} />
);

export const LabelChips = ({ labels }: { labels: Record<string, string> }) => (
  <span className="chips">
    {Object.entries(labels).map(([k, v]) => (
      <span key={k} className="chip">
        {k}={v}
      </span>
    ))}
  </span>
);

export const EmptyState = ({
  icon,
  heading,
  children,
}: {
  icon: keyof typeof icons;
  heading: string;
  children: ReactNode;
}) => (
  <div className="card empty">
    <div className="empty-icon">
      <Icon name={icon} size={22} />
    </div>
    <h2>{heading}</h2>
    <p className="muted">{children}</p>
  </div>
);

export const Banner = ({ children }: { children: ReactNode }) => (
  <div className="banner" role="alert">
    <Icon name="alert" size={14} />
    {children}
  </div>
);

export const SkeletonRows = ({ count }: { count: number }) => {
  const keys = Array.from(
    {
      length: count,
    },
    (_, i) => `skeleton-${i}`,
  );
  return (
    <div className="card rows" role="status" aria-busy="true" aria-label="Loading">
      {keys.map((k) => (
        <div key={k} className="row skeleton">
          <span className="shimmer w40" />
          <span className="shimmer w20" />
        </div>
      ))}
    </div>
  );
};

export const Field = ({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed as children
  <label className="field">
    <span>{label}</span>
    {children}
    {hint ? <small className="muted">{hint}</small> : null}
  </label>
);
