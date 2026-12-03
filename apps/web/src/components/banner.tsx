import type { ReactNode } from "react";
import { Icon } from "./icon.js";

export const Banner = ({ children }: { children: ReactNode }) => (
  <div className="banner" role="alert">
    <Icon name="alert" size={14} />
    {children}
  </div>
);
