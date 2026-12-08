import { z } from "zod";
import type { BoxRef, BoxRuntime, BoxSpec } from "./index.js";

/** Config settings for the in-memory fake box (tests and dev). */
export const FakeBoxSettings = z.strictObject({
  type: z.literal("fake"),
  image: z.string().min(1).default("fake"),
});
export type FakeBoxSettings = z.infer<typeof FakeBoxSettings>;

type FakeBox = {
  spec: BoxSpec;
  files: Map<string, string>;
};

/**
 * In-memory runtime for tests. Each box has a file map that tests can read
 * and write through `files(ref)`; it is snapshotted on hibernate.
 */
export const createFakeRuntime = (): BoxRuntime & {
  boxes: ReadonlyMap<BoxRef, FakeBox>;
  snapshots: ReadonlyMap<BoxRef, FakeBox>;
  /** Test-only: the running box's files. Throws for an unknown ref. */
  files(ref: BoxRef): Map<string, string>;
} => {
  const boxes = new Map<BoxRef, FakeBox>();
  const snapshots = new Map<BoxRef, FakeBox>();
  let seq = 0;

  const get = (ref: BoxRef): FakeBox => {
    const box = boxes.get(ref);
    if (!box) {
      throw new Error(`no box: ${ref}`);
    }
    return box;
  };

  return {
    capabilities: {
      snapshot: "disk",
    },
    boxes,
    snapshots,
    async create(spec) {
      const ref = `fake-${++seq}`;
      boxes.set(ref, {
        spec: {
          ...spec,
        },
        files: new Map(),
      });
      return ref;
    },
    files(ref) {
      return get(ref).files;
    },
    async destroy(ref) {
      boxes.delete(ref);
      snapshots.delete(ref);
    },
    async hibernate(ref) {
      const box = get(ref);
      const snap = `fake-snap-${++seq}`;
      snapshots.set(snap, {
        spec: box.spec,
        files: new Map(box.files),
      });
      boxes.delete(ref);
      return snap;
    },
    async resume(ref) {
      const snap = snapshots.get(ref);
      if (!snap) {
        throw new Error(`no snapshot: ${ref}`);
      }
      const next = `fake-${++seq}`;
      boxes.set(next, {
        spec: snap.spec,
        files: new Map(snap.files),
      });
      snapshots.delete(ref);
      return next;
    },
  };
};
