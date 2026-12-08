import { useEffect, useState } from "react";
import { errorText, isApiError } from "../api-client.js";

export type PollLoad<T> = {
  data?: T | undefined;
  error?: string | undefined;
  status?: number | undefined;
};

/**
 * Loads `fetcher` now and every `intervalMs` while the tab is visible. Data
 * resets when `key` changes; a failed refresh keeps the last data.
 */
export const usePoll = <T>(key: string, fetcher: () => Promise<T>, intervalMs = 30_000) => {
  const [load, setLoad] = useState<PollLoad<T>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` identifies the fetcher
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoad({});
    const tick = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const data = await fetcher();
          if (live) {
            setLoad({
              data,
            });
          }
        } catch (e) {
          if (live) {
            setLoad((l) => ({
              ...l,
              error: errorText(e),
              status: isApiError(e) ? e.status : 0,
            }));
          }
        }
      }
      if (live) {
        timer = setTimeout(tick, intervalMs);
      }
    };
    void tick();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        clearTimeout(timer);
        void tick();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [
    key,
    intervalMs,
  ]);
  return load;
};
