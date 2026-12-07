import { useEffect, useRef } from "react";
import { href } from "../lib/router.js";
import { shyHeader } from "../lib/shy-header.js";
import { Link } from "./link.js";
import { NamespacePicker } from "./namespace-picker.js";
import { ThemeToggle } from "./theme-toggle.js";

export const TopBar = ({ ns }: { ns: string }) => {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => (ref.current ? shyHeader(ref.current) : undefined), []);
  return (
    <header className="topbar" ref={ref}>
      <div className="topbar-inner">
        <Link to={href("/", ns)} className="brand">
          <span className="brand-name">Workspaces</span>
        </Link>
        <div className="spacer" />
        <NamespacePicker ns={ns} />
        <ThemeToggle />
      </div>
    </header>
  );
};
