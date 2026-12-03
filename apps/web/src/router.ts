import { type MouseEvent, useSyncExternalStore } from "react";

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
const notify = () => {
  for (const fn of listeners) {
    fn();
  }
};
addEventListener("popstate", notify);

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Current `pathname + search`; re-renders on navigation. */
export const useLocation = () => {
  const url = useSyncExternalStore(subscribe, () => location.pathname + location.search);
  return new URL(url, location.origin);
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

export const href = (path: string, ns: string) =>
  ns === "default" ? path : `${path}?ns=${encodeURIComponent(ns)}`;

export const onLinkClick = (to: string) => (e: MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) {
    return;
  }
  e.preventDefault();
  navigate(to);
};
