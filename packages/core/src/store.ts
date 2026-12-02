import type { BoxRef } from "@workspaces/box";
import type { Namespace, Workspace, WorkspaceState } from "@workspaces/contract";

/** Internal record: the wire `Workspace` plus fields never sent to clients. */
export type StoredWorkspace = Workspace & {
  boxRef: BoxRef;
};

export type WorkspaceListOptions = {
  after?: string | undefined;
  limit: number;
  state?: WorkspaceState | undefined;
  prefix?: string | undefined;
  labels?: Record<string, string> | undefined;
};

export type Store = {
  namespaces: {
    get(name: string): Promise<Namespace | undefined>;
    put(namespace: Namespace): Promise<void>;
    delete(name: string): Promise<void>;
    /** Namespaces sorted by name, starting after `after`. */
    list(options: { after?: string | undefined; limit: number }): Promise<Namespace[]>;
  };
  workspaces: {
    get(namespace: string, key: string): Promise<StoredWorkspace | undefined>;
    put(namespace: string, workspace: StoredWorkspace): Promise<void>;
    delete(namespace: string, key: string): Promise<void>;
    count(namespace: string): Promise<number>;
    /** Workspaces sorted by key, starting after `after`, matching every filter. */
    list(namespace: string, options: WorkspaceListOptions): Promise<StoredWorkspace[]>;
  };
};

export const createMemoryStore = (): Store => {
  const namespaces = new Map<string, Namespace>();
  const workspaces = new Map<string, StoredWorkspace>();
  const id = (namespace: string, key: string) => `${namespace}/${key}`;
  return {
    namespaces: {
      get: async (name) => namespaces.get(name),
      put: async (namespace) => {
        namespaces.set(namespace.name, namespace);
      },
      delete: async (name) => {
        namespaces.delete(name);
      },
      list: async ({ after, limit }) =>
        [
          ...namespaces.values(),
        ]
          .filter((n) => after === undefined || n.name > after)
          .sort((a, b) => (a.name < b.name ? -1 : 1))
          .slice(0, limit),
    },
    workspaces: {
      get: async (namespace, key) => workspaces.get(id(namespace, key)),
      put: async (namespace, workspace) => {
        workspaces.set(id(namespace, workspace.key), workspace);
      },
      delete: async (namespace, key) => {
        workspaces.delete(id(namespace, key));
      },
      count: async (namespace) =>
        [
          ...workspaces.keys(),
        ].filter((k) => k.startsWith(`${namespace}/`)).length,
      list: async (namespace, { after, limit, state, prefix, labels = {} }) =>
        [
          ...workspaces.entries(),
        ]
          .filter(([k]) => k.startsWith(`${namespace}/`))
          .map(([, w]) => w)
          .filter(
            (w) =>
              (after === undefined || w.key > after) &&
              (state === undefined || w.state === state) &&
              (prefix === undefined || w.key.startsWith(prefix)) &&
              Object.entries(labels).every(([name, value]) => w.labels[name] === value),
          )
          .sort((a, b) => (a.key < b.key ? -1 : 1))
          .slice(0, limit),
    },
  };
};
