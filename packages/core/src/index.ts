import { type BoxRuntime, type BoxSettings, createFakeRuntime } from "@workspaces/box";
import { createMemoryStore } from "@workspaces/store";
import { createNamespaces, type NamespaceDef } from "./namespaces.js";
import { createStore, type Store } from "./store.js";
import { createWorkspaces } from "./workspaces.js";

export type { Ctx } from "./ctx.js";
export type { NamespaceDef } from "./namespaces.js";
export type { CoreError, Result } from "./result.js";
export type { Store, StoredWorkspace, Versioned } from "./store.js";
export { createStore } from "./store.js";

export type CoreDeps = {
  store?: Store;
  now?: () => Date;
  /** Declared namespaces. Defaults to one `default` namespace on the fake box. */
  namespaces?: NamespaceDef[];
  /** Returns the runtime for a box's settings. Defaults to one shared fake runtime. */
  runtimeFor?: (box: BoxSettings) => BoxRuntime;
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
}: CoreDeps = {}) => {
  const defs = new Map(
    namespaces.map((n) => [
      n.name,
      n,
    ]),
  );
  const fake = createFakeRuntime();
  return {
    namespaces: createNamespaces({
      store,
      defs,
    }),
    workspaces: createWorkspaces({
      store,
      now,
      defs,
      runtimeFor: runtimeFor ?? (() => fake),
    }),
  };
};

export type Core = ReturnType<typeof createCore>;
