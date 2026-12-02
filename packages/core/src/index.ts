import { type BoxRuntime, createFakeRuntime } from "@workspaces/box";
import { createNamespaces } from "./namespaces.js";
import { createMemoryStore, type Store } from "./store.js";
import { createWorkspaces } from "./workspaces.js";

export type { Ctx } from "./ctx.js";
export type { CoreError, Result } from "./result.js";
export type { Store, StoredWorkspace } from "./store.js";
export { createMemoryStore } from "./store.js";

export type CoreDeps = {
  store?: Store;
  now?: () => Date;
  box?: BoxRuntime;
};

export const createCore = ({
  store = createMemoryStore(),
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
