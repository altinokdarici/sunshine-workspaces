import type { MouseEvent } from "react";

export type Route =
  | {
      name: "list";
    }
  | {
      name: "detail";
      key: string;
    }
  | {
      name: "namespaces";
    }
  | {
      name: "namespace";
      ns: string;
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
  if (pathname === "/namespaces") {
    return {
      name: "namespaces",
    };
  }
  const n = /^\/n\/([^/]+)$/.exec(pathname);
  if (n?.[1]) {
    return {
      name: "namespace",
      ns: decodeURIComponent(n[1]),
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
const notify = () => {
  for (const fn of listeners) {
    fn();
  }
};
addEventListener("popstate", notify);

export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export const navigate = (url: string) => {
  history.pushState(null, "", url);
  notify();
};

/** Updates query params without adding a history entry. */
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
  notify();
};

export const nsOf = (url: URL) => url.searchParams.get("ns") || "default";

export const RANGES = [
  7,
  30,
  90,
] as const;

/** The `days` query param: 7, 30 or 90, else 30. */
export const daysOf = (url: URL) => {
  const d = Number(url.searchParams.get("days"));
  return RANGES.find((r) => r === d) ?? 30;
};

export const href = (path: string, ns: string) =>
  ns === "default" ? path : `${path}?ns=${encodeURIComponent(ns)}`;

export const onLinkClick = (to: string) => (e: MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) {
    return;
  }
  e.preventDefault();
  navigate(to);
};
