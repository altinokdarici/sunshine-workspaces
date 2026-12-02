import { createNamespaces } from "./namespaces.js";
import { createMemoryStore, type Store } from "./store.js";
import { createWorkspaces } from "./workspaces.js";

export type { Ctx } from "./ctx.js";
export type { CoreError, Result } from "./result.js";
export type { Store } from "./store.js";
export { createMemoryStore } from "./store.js";

export type CoreDeps = {
  store?: Store;
  now?: () => Date;
};

export const createCore = ({
  store = createMemoryStore(),
  now = () => new Date(),
}: CoreDeps = {}) => ({
  namespaces: createNamespaces({
    store,
    now,
  }),
  workspaces: createWorkspaces({
    store,
    now,
  }),
});

export type Core = ReturnType<typeof createCore>;
