import type { ReactNode } from "react";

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
