import type { WorkspaceMetrics } from "@workspaces/contract";
import { useEffect, useState } from "react";
import { api, errorText } from "../api-client.js";

export type MetricsLoad = {
  data?: WorkspaceMetrics | undefined;
  error?: string | undefined;
};

/**
 * Polls a workspace's metrics: every 2 s while `busy` or a message is active,
 * else every 20 s; paused while the tab is hidden. A failure keeps the last data.
 */
export const useMetrics = (ns: string, key: string, busy: boolean): MetricsLoad => {
  const [load, setLoad] = useState<MetricsLoad>({});
  const active = busy || (load.data?.totals.active ?? 0) > 0;

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = "";
    const tick = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const data = await api.getMetrics(ns, key);
          const text = JSON.stringify(data);
          if (live && text !== last) {
            last = text;
            setLoad({
              data,
            });
          } else if (live) {
            setLoad((l) =>
              l.error
                ? {
                    ...l,
                    error: undefined,
                  }
                : l,
            );
          }
        } catch (e) {
          if (live) {
            setLoad((l) => ({
              ...l,
              error: errorText(e),
            }));
          }
        }
      }
      if (live) {
        timer = setTimeout(tick, active ? 2000 : 20_000);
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
    ns,
    key,
    active,
  ]);

  return load;
};
