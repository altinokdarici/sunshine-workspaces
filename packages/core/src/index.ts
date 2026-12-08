import { type BoxRuntime, type BoxSettings, createFakeRuntime } from "@workspaces/box";
import { createMemoryStore } from "@workspaces/store";
import { createGithub, type GithubAppDef } from "./github.js";
import { createLifecycle } from "./lifecycle.js";
import { createMessages } from "./messages.js";
import { createMetrics } from "./metrics.js";
import { createNamespaces, type NamespaceDef } from "./namespaces.js";
import type { Observer } from "./observer.js";
import { createReaper } from "./reaper.js";
import { createStore, type Store } from "./store.js";
import { createWorkspaces, wire } from "./workspaces.js";

export type { Ctx } from "./ctx.js";
export type { GithubAppDef } from "./github.js";
export type { NamespaceDef } from "./namespaces.js";
export type { Observer } from "./observer.js";
export { startExpiryLoop, startReaperLoop } from "./reaper.js";
export type { CoreError } from "./result.js";
export { buildSpans, type EventSpan } from "./spans.js";
export { createStore } from "./store.js";
export type { SessionEvent } from "./usage.js";

export type CoreDeps = {
  store?: Store;
  now?: () => Date;
  /** Declared namespaces. Defaults to one `default` namespace on the fake box. */
  namespaces?: NamespaceDef[];
  /** Returns the runtime for a box's settings. Defaults to one shared fake runtime. */
  runtimeFor?: (box: BoxSettings) => BoxRuntime;
  /** Extra env passed to every box, e.g. `WORKSPACES_URL`. */
  boxEnv?: Record<string, string>;
  /** How often a message long-poll re-checks the store. */
  pollIntervalMs?: number;
  /** A running message with no heartbeat for this long is failed as lost (default 2 min). */
  lostAfterMs?: number;
  /** A workspace hibernating or resuming for this long is retried by the reaper (default 5 min). */
  stuckAfterMs?: number;
  /** Hooks called after messages finish and box operations are recorded, e.g. for telemetry. */
  observer?: Observer;
  /** GitHub API client for namespaces with a GitHub App; injectable for tests. */
  fetch?: typeof fetch;
};

const fallbackNamespaces: NamespaceDef[] = [
  {
    name: "default",
    labels: {},
    defaultTtl: "P14D",
    box: {
      type: "fake",
      image: "fake",
    },
  },
];

export const createCore = ({
  store = createStore(createMemoryStore()),
  now = () => new Date(),
  namespaces = fallbackNamespaces,
  runtimeFor,
  boxEnv = {},
  pollIntervalMs,
  lostAfterMs,
  stuckAfterMs,
  observer: outer = {},
  fetch: fetchFn,
}: CoreDeps = {}) => {
  const defs = new Map(
    namespaces.map((n) => [
      n.name,
      n,
    ]),
  );
  const apps = new Map<string, GithubAppDef>();
  for (const n of namespaces) {
    if (n.copilot?.githubApp) {
      apps.set(n.name, n.copilot.githubApp);
    }
  }
  const github = createGithub({
    store,
    apps,
    now,
    ...(fetchFn
      ? {
          fetch: fetchFn,
        }
      : {}),
  });
  // Revokes a message's GitHub tokens once it finishes, however it finished.
  const observer: Observer = {
    ...outer,
    messageFinished: (info) => {
      void github.release(info.message.id);
      outer.messageFinished?.(info);
    },
  };
  const fake = createFakeRuntime();
  const runtime = runtimeFor ?? (() => fake);
  const lifecycle = createLifecycle({
    store,
    now,
    defs,
    runtimeFor: runtime,
    wire,
    observer,
    ...(stuckAfterMs === undefined
      ? {}
      : {
          stuckAfterMs,
        }),
  });
  const messages = createMessages({
    store,
    now,
    onQueued: lifecycle.wake,
    observer,
    ...(pollIntervalMs === undefined
      ? {}
      : {
          pollIntervalMs,
        }),
    ...(lostAfterMs === undefined
      ? {}
      : {
          lostAfterMs,
        }),
  });
  return {
    namespaces: createNamespaces({
      store,
      defs,
    }),
    workspaces: createWorkspaces({
      store,
      now,
      defs,
      runtimeFor: runtime,
      boxEnv,
      observer,
    }),
    messages,
    github,
    metrics: createMetrics({
      store,
      now,
      defs,
    }),
    lifecycle,
    reaper: createReaper({
      messages,
      lifecycle,
      namespaces: () => defs.keys(),
    }),
  };
};

export type Core = ReturnType<typeof createCore>;
