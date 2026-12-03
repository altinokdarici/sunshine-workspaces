import { h } from "./h.js";

export type Route =
  | {
      name: "list";
    }
  | {
      name: "detail";
      key: string;
    }
  | {
      name: "notFound";
    };

export const matchRoute = (pathname: string): Route => {
  if (pathname === "/") {
    return {
      name: "list",
    };
  }
  const m = /^\/w\/(.+)$/.exec(pathname);
  if (m?.[1]) {
    return {
      name: "detail",
      key: decodeURIComponent(m[1]),
    };
  }
  return {
    name: "notFound",
  };
};

const listeners = new Set<() => void>();

export const onNavigate = (fn: () => void) => listeners.add(fn);

const notify = () => {
  for (const fn of listeners) {
    fn();
  }
};
addEventListener("popstate", notify);

export const navigate = (url: string, replace = false) => {
  if (replace) {
    history.replaceState(null, "", url);
  } else {
    history.pushState(null, "", url);
  }
  notify();
};

/** Updates query params in place without re-rendering. */
export const setParams = (params: Record<string, string | undefined>) => {
  const url = new URL(location.href);
  for (const [k, v] of Object.entries(params)) {
    if (v) {
      url.searchParams.set(k, v);
    } else {
      url.searchParams.delete(k);
    }
  }
  history.replaceState(null, "", url);
};

export const currentNs = () => new URLSearchParams(location.search).get("ns") || "default";

export const href = (path: string, ns = currentNs()) =>
  ns === "default" ? path : `${path}?ns=${encodeURIComponent(ns)}`;

export const link = (path: string, ...children: (Node | string)[]) =>
  h(
    "a",
    {
      href: path,
      onclick: (e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) {
          return;
        }
        e.preventDefault();
        navigate(path);
      },
    },
    ...children,
  );
