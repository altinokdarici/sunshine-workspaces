import type { Namespace } from "@workspaces/contract";

export type Store = {
  namespaces: {
    get(name: string): Promise<Namespace | undefined>;
    insert(namespace: Namespace): Promise<void>;
  };
};

export const createMemoryStore = (): Store => {
  const namespaces = new Map<string, Namespace>();
  return {
    namespaces: {
      get: async (name) => namespaces.get(name),
      insert: async (namespace) => {
        namespaces.set(namespace.name, namespace);
      },
    },
  };
};
