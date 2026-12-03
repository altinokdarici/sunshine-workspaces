import { afterEach, describe, expect, it } from "vitest";
import { type Backend, isStoreConflict, type Row } from "./index.js";

const collect = async (rows: AsyncIterable<Row>) => {
  const out: Row[] = [];
  for await (const row of rows) {
    out.push(row);
  }
  return out;
};

const conflict = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(isStoreConflict(error)).toBe(true);
};

/** Shared behavior every `Backend` must satisfy. */
export const runStoreContract = (name: string, factory: () => Backend | Promise<Backend>) => {
  describe(`${name} store contract`, () => {
    let open: Backend[] = [];
    const make = async () => {
      const store = await factory();
      open.push(store);
      return store;
    };
    afterEach(async () => {
      await Promise.all(open.map((s) => s.close?.()));
      open = [];
    });

    it("returns undefined for a missing key", async () => {
      const store = await make();
      expect(await store.get("p", "k")).toBeUndefined();
    });

    it("creates only if absent", async () => {
      const store = await make();
      await store.batch([
        {
          type: "put",
          partition: "p",
          key: "k",
          value: {
            a: 1,
          },
        },
      ]);
      expect((await store.get("p", "k"))?.value).toEqual({
        a: 1,
      });
      await conflict(
        store.batch([
          {
            type: "put",
            partition: "p",
            key: "k",
            value: 2,
          },
        ]),
      );
      expect((await store.get("p", "k"))?.value).toEqual({
        a: 1,
      });
    });

    it("replaces with a matching etag and changes the etag", async () => {
      const store = await make();
      await store.batch([
        {
          type: "put",
          partition: "p",
          key: "k",
          value: 1,
        },
      ]);
      const first = await store.get("p", "k");
      await store.batch([
        {
          type: "put",
          partition: "p",
          key: "k",
          value: 2,
          etag: first?.etag,
        },
      ]);
      const second = await store.get("p", "k");
      expect(second?.value).toBe(2);
      expect(second?.etag).not.toBe(first?.etag);
      await conflict(
        store.batch([
          {
            type: "put",
            partition: "p",
            key: "k",
            value: 3,
            etag: first?.etag,
          },
        ]),
      );
      await conflict(
        store.batch([
          {
            type: "put",
            partition: "p",
            key: "missing",
            value: 3,
            etag: "1",
          },
        ]),
      );
      expect((await store.get("p", "k"))?.value).toBe(2);
    });

    it("deletes unconditionally and conditionally", async () => {
      const store = await make();
      await store.batch([
        {
          type: "put",
          partition: "p",
          key: "a",
          value: 1,
        },
        {
          type: "put",
          partition: "p",
          key: "b",
          value: 2,
        },
      ]);
      await store.batch([
        {
          type: "delete",
          partition: "p",
          key: "a",
        },
      ]);
      await store.batch([
        {
          type: "delete",
          partition: "p",
          key: "never",
        },
      ]);
      expect(await store.get("p", "a")).toBeUndefined();
      await conflict(
        store.batch([
          {
            type: "delete",
            partition: "p",
            key: "b",
            etag: "stale",
          },
        ]),
      );
      const b = await store.get("p", "b");
      await store.batch([
        {
          type: "delete",
          partition: "p",
          key: "b",
          etag: b?.etag,
        },
      ]);
      expect(await store.get("p", "b")).toBeUndefined();
    });

    it("rolls back the whole batch on conflict", async () => {
      const store = await make();
      await store.batch([
        {
          type: "put",
          partition: "p",
          key: "b",
          value: "old",
        },
      ]);
      await conflict(
        store.batch([
          {
            type: "put",
            partition: "p",
            key: "a",
            value: "new",
          },
          {
            type: "delete",
            partition: "p",
            key: "b",
          },
          {
            type: "put",
            partition: "p",
            key: "b",
            value: "x",
            etag: "stale",
          },
        ]),
      );
      expect(await store.get("p", "a")).toBeUndefined();
      expect((await store.get("p", "b"))?.value).toBe("old");
    });

    it("lists by prefix in key order within a partition", async () => {
      const store = await make();
      await store.batch(
        [
          "w/c",
          "w/a",
          "n/x",
          "w/b",
        ].map((key) => ({
          type: "put" as const,
          partition: "p",
          key,
          value: key,
        })),
      );
      await store.batch([
        {
          type: "put",
          partition: "q",
          key: "w/z",
          value: 0,
        },
      ]);
      const rows = await collect(store.list("p", "w/"));
      expect(rows.map((r) => r.key)).toEqual([
        "w/a",
        "w/b",
        "w/c",
      ]);
      expect(rows[0]?.etag).toBe((await store.get("p", "w/a"))?.etag);
      expect((await collect(store.list("p"))).length).toBe(4);
      expect(await collect(store.list("empty", ""))).toEqual([]);
    });

    it("isolates stored values from caller mutation", async () => {
      const store = await make();
      const value = {
        list: [
          1,
        ],
      };
      await store.batch([
        {
          type: "put",
          partition: "p",
          key: "k",
          value,
        },
      ]);
      value.list.push(2);
      const read = await store.get("p", "k");
      expect(read?.value).toEqual({
        list: [
          1,
        ],
      });
      (
        read as unknown as {
          value: {
            list: number[];
          };
        }
      ).value.list.push(3);
      expect((await store.get("p", "k"))?.value).toEqual({
        list: [
          1,
        ],
      });
    });
  });
};
