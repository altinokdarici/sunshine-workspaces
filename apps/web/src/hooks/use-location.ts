import { useSyncExternalStore } from "react";
import { subscribe } from "../lib/router.js";

/** Current `pathname + search`; re-renders on navigation. */
export const useLocation = () => {
  const url = useSyncExternalStore(subscribe, () => location.pathname + location.search);
  return new URL(url, location.origin);
};
