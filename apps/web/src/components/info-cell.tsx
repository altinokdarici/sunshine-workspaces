import type { ReactNode } from "react";

export const InfoCell = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="info-cell">
    <div className="info-label">{label}</div>
    <div className="info-value">{children}</div>
  </div>
);
