import type { ReactNode } from "react";
import { Icon, type icons } from "./icon.js";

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
