import { useEffect, useState } from "react";
import { api } from "./api.js";
import { href, matchRoute, navigate } from "./router.js";
import { Link } from "./ui.js";

type Theme = "system" | "light" | "dark";
const themes: Theme[] = [
  "system",
  "light",
  "dark",
];

const readTheme = (): Theme => {
  try {
    const t = localStorage.getItem("theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
};

const ThemeToggle = () => {
  const [pref, setPref] = useState(readTheme);
  useEffect(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const isDark = pref === "dark" || (pref === "system" && dark.matches);
      document.documentElement.dataset.theme = isDark ? "dark" : "light";
    };
    apply();
    try {
      localStorage.setItem("theme", pref);
    } catch {}
    dark.addEventListener("change", apply);
    return () => dark.removeEventListener("change", apply);
  }, [
    pref,
  ]);
  return (
    <div className="segmented" role="radiogroup" aria-label="Theme">
      {themes.map((t) => (
        <label key={t}>
          <input
            type="radio"
            name="theme"
            value={t}
            checked={t === pref}
            onChange={() => setPref(t)}
          />
          <span>{t[0]?.toUpperCase() + t.slice(1)}</span>
        </label>
      ))}
    </div>
  );
};

const NamespacePicker = ({ ns }: { ns: string }) => {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    api
      .listNamespaces()
      .then((list) => setNames(list.items.map((n) => n.name)))
      .catch(() => {});
  }, []);
  const options = names.includes(ns)
    ? names
    : [
        ns,
        ...names,
      ];
  return (
    <label className="ns-picker">
      <span className="muted">Namespace</span>
      <select value={ns} onChange={(e) => navigate(href("/", e.target.value))}>
        {options.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
};

export const TopBar = ({ url, ns }: { url: URL; ns: string }) => {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let lastY = scrollY;
    const onScroll = () => {
      setHidden(scrollY > lastY && scrollY > 56);
      lastY = scrollY;
    };
    addEventListener("scroll", onScroll, {
      passive: true,
    });
    return () => removeEventListener("scroll", onScroll);
  }, []);
  const onList = matchRoute(url.pathname).name === "list";
  return (
    <header className={hidden ? "topbar hidden" : "topbar"}>
      <div className="topbar-inner">
        <Link to={href("/", ns)} className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span>Workspaces</span>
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
