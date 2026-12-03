import { useEffect, useState } from "react";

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
