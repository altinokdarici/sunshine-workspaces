import { useHideOnScroll } from "../hooks/use-hide-on-scroll.js";
import { href, matchRoute } from "../lib/router.js";
import { BrandMark } from "./brand-mark.js";
import { Link } from "./link.js";
import { NamespacePicker } from "./namespace-picker.js";
import { ThemeToggle } from "./theme-toggle.js";

export const TopBar = ({ url, ns }: { url: URL; ns: string }) => {
  const hidden = useHideOnScroll(56);
  const onList = matchRoute(url.pathname).name === "list";
  return (
    <header className={hidden ? "topbar hidden" : "topbar"}>
      <div className="topbar-inner">
        <Link to={href("/", ns)} className="brand">
          <BrandMark />
          <span className="brand-name">Workspaces</span>
        </Link>
        <nav aria-label="Main">
          <Link to={href("/", ns)} className={onList ? "nav-link active" : "nav-link"}>
            Workspaces
          </Link>
        </nav>
        <div className="spacer" />
        <NamespacePicker ns={ns} />
        <ThemeToggle />
      </div>
    </header>
  );
};
