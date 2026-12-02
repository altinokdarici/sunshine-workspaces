import type { Namespace, Workspace } from "@workspaces/contract";

export type Store = {
  namespaces: {
    get(name: string): Promise<Namespace | undefined>;
    put(namespace: Namespace): Promise<void>;
    delete(name: string): Promise<void>;
    /** Namespaces sorted by name, starting after `after`. */
    list(options: { after?: string | undefined; limit: number }): Promise<Namespace[]>;
  };
  workspaces: {
    get(namespace: string, key: string): Promise<Workspace | undefined>;
    put(namespace: string, workspace: Workspace): Promise<void>;
  };
};

export const createMemoryStore = (): Store => {
  const namespaces = new Map<string, Namespace>();
  const workspaces = new Map<string, Workspace>();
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
        [...namespaces.values()]
          .filter((n) => after === undefined || n.name > after)
          .sort((a, b) => (a.name < b.name ? -1 : 1))
          .slice(0, limit),
    },
    workspaces: {
      get: async (namespace, key) => workspaces.get(id(namespace, key)),
      put: async (namespace, workspace) => {
        workspaces.set(id(namespace, workspace.key), workspace);
      },
    },
  };
};
