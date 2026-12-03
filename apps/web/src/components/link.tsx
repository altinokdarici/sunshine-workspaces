import type { ReactNode } from "react";
import { onLinkClick } from "../lib/router.js";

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
