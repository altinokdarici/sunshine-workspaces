export type BoxSpec = {
  namespace: string;
  key: string;
  image: string;
  /** Environment variables set in the box's main process. */
  env?: Record<string, string>;
};

/** Opaque, runtime-specific handle (e.g. a container id). */
export type BoxRef = string;

/**
 * What a runtime keeps across hibernate: `"none"` can't hibernate, `"disk"`
 * keeps the filesystem (processes restart on resume), `"memory"` also keeps
 * running processes.
 */
export type BoxCapabilities = {
  snapshot: "none" | "disk" | "memory";
};

export type BoxRuntime = {
  capabilities: BoxCapabilities;
  create(spec: BoxSpec): Promise<BoxRef>;
  /**
   * Idempotent: destroying an unknown or already-destroyed ref resolves.
   * Also removes any snapshots the box left behind, whether `ref` is a
   * running box or a hibernated one.
   */
  destroy(ref: BoxRef): Promise<void>;
  /**
   * Stops the box, keeping what `capabilities.snapshot` says. Returns the
   * hibernated box's ref (may equal `ref`), which only `resume` and `destroy`
   * accept. Not called when `capabilities.snapshot` is `"none"`.
   */
  hibernate(ref: BoxRef): Promise<BoxRef>;
  /** Starts a box from a hibernated ref (same env and labels) and returns the running ref (may equal `ref`). */
  resume(ref: BoxRef): Promise<BoxRef>;
};

/**
 * Settings for one kind of box, as written in config. Each box package exports
 * a zod schema for its own settings with a literal `type` and an `image`.
 */
export type BoxSettings = {
  type: string;
  image: string;
  [setting: string]: unknown;
};

export { createFakeRuntime, FakeBoxSettings } from "./fake.js";
