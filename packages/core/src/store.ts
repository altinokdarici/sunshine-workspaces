import type { Namespace } from "@workspaces/contract";

export type Store = {
  namespaces: {
    get(name: string): Promise<Namespace | undefined>;
    put(namespace: Namespace): Promise<void>;
    delete(name: string): Promise<void>;
    /** Namespaces sorted by name, starting after `after`. */
    list(options: { after?: string | undefined; limit: number }): Promise<Namespace[]>;
  };
};

export const createMemoryStore = (): Store => {
  const namespaces = new Map<string, Namespace>();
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
  };
};
