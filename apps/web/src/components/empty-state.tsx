import type { ReactNode } from "react";
import { Icon, type icons } from "./icon.js";

export const EmptyState = ({
  icon,
  heading,
  children,
  tone,
}: {
  tone?: "error";
  icon: keyof typeof icons;
  heading: string;
  children: ReactNode;
}) => (
  <div className={tone ? `empty empty-${tone}` : "empty"}>
    <div className="empty-icon">
      <Icon name={icon} size={22} />
    </div>
    <h2>{heading}</h2>
    <p>{children}</p>
  </div>
);
