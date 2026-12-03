import { useEffect, useState } from "react";
import { Icon } from "./icon.js";

type Theme = "system" | "light" | "dark";
const themes: Theme[] = [
  "system",
  "light",
  "dark",
];

const iconFor = {
  system: "monitor",
  light: "sun",
  dark: "moon",
} as const;

const readTheme = (): Theme => {
  try {
    const t = localStorage.getItem("theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
};

export const ThemeToggle = () => {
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
    <div className="theme-toggle" role="radiogroup" aria-label="Theme">
      {themes.map((t) => (
        <label key={t} title={`${t[0]?.toUpperCase()}${t.slice(1)} theme`}>
          <input
            type="radio"
            name="theme"
            value={t}
            checked={t === pref}
            aria-label={`${t} theme`}
            onChange={() => setPref(t)}
          />
          <span>
            <Icon name={iconFor[t]} size={15} stroke={1.8} />
          </span>
        </label>
      ))}
    </div>
  );
};
