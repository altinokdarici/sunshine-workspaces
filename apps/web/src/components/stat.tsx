import type { ReactNode } from "react";

export const Stat = ({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) => (
  <div className="stat">
    <div className="stat-label">{label}</div>
    <div className="stat-value">{value}</div>
    {sub ? <div className="stat-sub">{sub}</div> : null}
  </div>
);
