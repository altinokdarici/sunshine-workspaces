import type { BoxRef } from "@workspaces/box";
import type { Namespace, Workspace, WorkspaceState } from "@workspaces/contract";
import { type Backend, isStoreConflict, type Json } from "@workspaces/store";

/** Internal record: the wire `Workspace` plus fields never sent to clients. */
export type StoredWorkspace = Workspace & {
  boxRef: BoxRef;
};

/** A record with the etag it was read at, for conditional writes. */
export type Versioned<T> = {
  value: T;
  etag: string;
};

export type WorkspaceListOptions = {
  after?: string | undefined;
  limit: number;
  state?: WorkspaceState | undefined;
  prefix?: string | undefined;
  labels?: Record<string, string> | undefined;
};

/**
 * Writes return `false` when a precondition fails: `create` when the record
 * exists, `update`/`delete` when the record changed since it was read.
 */
export type Store = {
  namespaces: {
    get(name: string): Promise<Versioned<Namespace> | undefined>;
    create(namespace: Namespace): Promise<boolean>;
    update(namespace: Namespace, etag: string): Promise<boolean>;
    delete(name: string, etag: string): Promise<boolean>;
    /** Namespaces sorted by name, starting after `after`. */
    list(options: { after?: string | undefined; limit: number }): Promise<Namespace[]>;
  };
  workspaces: {
    get(namespace: string, key: string): Promise<Versioned<StoredWorkspace> | undefined>;
    create(namespace: string, workspace: StoredWorkspace): Promise<boolean>;
    update(namespace: string, workspace: StoredWorkspace, etag: string): Promise<boolean>;
    delete(namespace: string, key: string, etag: string): Promise<boolean>;
    count(namespace: string): Promise<number>;
    /** Workspaces sorted by key, starting after `after`, matching every filter. */
    list(namespace: string, options: WorkspaceListOptions): Promise<StoredWorkspace[]>;
  };
};

const NAMESPACES = "namespaces";
const workspacesOf = (namespace: string) => `workspaces/${namespace}`;

/** Persists namespaces and workspaces in a key-value `Backend`. */
export const createStore = (backend: Backend): Store => {
  const attempt = async (write: Promise<void>) => {
    try {
      await write;
      return true;
    } catch (e) {
      if (isStoreConflict(e)) {
        return false;
      }
      throw e;
    }
  };
  const read = async <T>(partition: string, key: string) =>
    (await backend.get(partition, key)) as Versioned<T> | undefined;
  const put = (partition: string, key: string, value: unknown, etag?: string) =>
    attempt(
      backend.batch([
        {
          type: "put",
          partition,
          key,
          value: value as Json,
          etag,
        },
      ]),
    );
  const remove = (partition: string, key: string, etag: string) =>
    attempt(
      backend.batch([
        {
          type: "delete",
          partition,
          key,
          etag,
        },
      ]),
    );
  const scan = async function* <T>(partition: string, after?: string, prefix?: string) {
    for await (const row of backend.list(partition, prefix)) {
      if (after === undefined || row.key > after) {
        yield row.value as T;
      }
    }
  };

  return {
    namespaces: {
      get: (name) => read(NAMESPACES, name),
      create: (namespace) => put(NAMESPACES, namespace.name, namespace),
      update: (namespace, etag) => put(NAMESPACES, namespace.name, namespace, etag),
      delete: (name, etag) => remove(NAMESPACES, name, etag),
      list: async ({ after, limit }) => {
        const items: Namespace[] = [];
        for await (const n of scan<Namespace>(NAMESPACES, after)) {
          if (items.length >= limit) {
            break;
          }
          items.push(n);
        }
        return items;
      },
    },
    workspaces: {
      get: (namespace, key) => read(workspacesOf(namespace), key),
      create: (namespace, workspace) => put(workspacesOf(namespace), workspace.key, workspace),
      update: (namespace, workspace, etag) =>
        put(workspacesOf(namespace), workspace.key, workspace, etag),
      delete: (namespace, key, etag) => remove(workspacesOf(namespace), key, etag),
      count: async (namespace) => {
        let n = 0;
        for await (const _ of backend.list(workspacesOf(namespace))) {
          n++;
        }
        return n;
      },
      list: async (namespace, { after, limit, state, prefix, labels = {} }) => {
        const items: StoredWorkspace[] = [];
        for await (const w of scan<StoredWorkspace>(workspacesOf(namespace), after, prefix)) {
          if (items.length >= limit) {
            break;
          }
          if (
            (state === undefined || w.state === state) &&
            Object.entries(labels).every(([name, value]) => w.labels[name] === value)
          ) {
            items.push(w);
          }
        }
        return items;
      },
    },
  };
};
