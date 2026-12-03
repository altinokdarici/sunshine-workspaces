import { api } from "./api.js";
import { h } from "./h.js";
import { currentNs, href, link, matchRoute, navigate, onNavigate } from "./router.js";

type Theme = "system" | "light" | "dark";

const readTheme = (): Theme => {
  try {
    const t = localStorage.getItem("theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
};

const dark = matchMedia("(prefers-color-scheme: dark)");

const applyTheme = (pref: Theme) => {
  const isDark = pref === "dark" || (pref === "system" && dark.matches);
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
};

const themeToggle = () => {
  let pref = readTheme();
  dark.addEventListener("change", () => applyTheme(pref));
  const options: Theme[] = [
    "system",
    "light",
    "dark",
  ];
  return h(
    "div",
    {
      class: "segmented",
      role: "radiogroup",
      "aria-label": "Theme",
    },
    options.map((value) => {
      const input = h("input", {
        type: "radio",
        name: "theme",
        value,
        checked: value === pref,
        onchange: () => {
          pref = value;
          try {
            localStorage.setItem("theme", value);
          } catch {}
          applyTheme(value);
        },
      });
      return h("label", null, input, h("span", null, value[0]?.toUpperCase() + value.slice(1)));
    }),
  );
};

const namespacePicker = () => {
  const select = h("select", {
    "aria-label": "Namespace",
    onchange: () => navigate(href("/", select.value)),
  });
  const fill = (names: string[]) => {
    const ns = currentNs();
    const all = names.includes(ns)
      ? names
      : [
          ns,
          ...names,
        ];
    select.replaceChildren(
      ...all.map((n) =>
        h(
          "option",
          {
            value: n,
            selected: n === ns,
          },
          n,
        ),
      ),
    );
  };
  fill([]);
  api
    .listNamespaces()
    .then((list) => fill(list.items.map((n) => n.name)))
    .catch(() => {});
  onNavigate(() => {
    if (select.value !== currentNs()) {
      fill(
        [
          ...select.options,
        ].map((o) => o.value),
      );
    }
  });
  return h(
    "label",
    {
      class: "ns-picker",
    },
    h(
      "span",
      {
        class: "muted",
      },
      "Namespace",
    ),
    select,
  );
};

export const topBar = () => {
  const nav = link(href("/"), "Workspaces");
  nav.className = "nav-link";
  const sync = () => nav.classList.toggle("active", matchRoute(location.pathname).name === "list");
  sync();
  onNavigate(() => {
    nav.href = href("/");
    brand.href = href("/");
    sync();
  });
  const brand = link(
    href("/"),
    h("span", {
      class: "brand-mark",
      "aria-hidden": "true",
    }),
    h("span", null, "Workspaces"),
  );
  brand.className = "brand";
  const bar = h(
    "header",
    {
      class: "topbar",
    },
    h(
      "div",
      {
        class: "topbar-inner",
      },
      brand,
      h(
        "nav",
        {
          "aria-label": "Main",
        },
        nav,
      ),
      h("div", {
        class: "spacer",
      }),
      namespacePicker(),
      themeToggle(),
    ),
  );

  let lastY = scrollY;
  addEventListener(
    "scroll",
    () => {
      const y = scrollY;
      bar.classList.toggle("hidden", y > lastY && y > 56);
      lastY = y;
    },
    {
      passive: true,
    },
  );
  return bar;
};
