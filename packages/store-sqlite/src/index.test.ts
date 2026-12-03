import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStoreContract } from "@workspaces/store/contract";
import { afterAll, expect, it } from "vitest";
import { createSqliteStore } from "./index.js";

const dir = mkdtempSync(join(tmpdir(), "store-sqlite-"));
afterAll(() =>
  rmSync(dir, {
    recursive: true,
    force: true,
  }),
);
let n = 0;

runStoreContract("sqlite :memory:", () =>
  createSqliteStore({
    path: ":memory:",
  }),
);
runStoreContract("sqlite file", () =>
  createSqliteStore({
    path: join(dir, `${++n}.db`),
  }),
);

it("persists across reopen", async () => {
  const path = join(dir, "reopen.db");
  const a = createSqliteStore({
    path,
  });
  await a.batch([
    {
      type: "put",
      partition: "p",
      key: "k",
      value: {
        v: 1,
      },
    },
  ]);
  await a.close?.();
  const b = createSqliteStore({
    path,
  });
  expect((await b.get("p", "k"))?.value).toEqual({
    v: 1,
  });
  await b.close?.();
});
