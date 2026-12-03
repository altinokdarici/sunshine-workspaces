import type { ReactNode } from "react";

export const FieldRow = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="kv">
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);
