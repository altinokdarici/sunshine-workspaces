import { type BoxRuntime, createFakeRuntime } from "@workspaces/box";
import { createMemoryStore } from "@workspaces/store";
import { createNamespaces } from "./namespaces.js";
import { createStore, type Store } from "./store.js";
import { createWorkspaces } from "./workspaces.js";

export type { Ctx } from "./ctx.js";
export type { CoreError, Result } from "./result.js";
export type { Store, StoredWorkspace, Versioned } from "./store.js";
export { createStore } from "./store.js";

export type CoreDeps = {
  store?: Store;
  now?: () => Date;
  box?: BoxRuntime;
};

export const createCore = ({
  store = createStore(createMemoryStore()),
  now = () => new Date(),
  box = createFakeRuntime(),
}: CoreDeps = {}) => ({
  namespaces: createNamespaces({
    store,
    now,
  }),
  workspaces: createWorkspaces({
    store,
    now,
    box,
  }),
});

export type Core = ReturnType<typeof createCore>;
