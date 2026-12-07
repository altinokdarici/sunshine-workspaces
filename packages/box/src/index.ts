export type BoxSpec = {
  namespace: string;
  key: string;
  image: string;
  /** Environment variables set in the box's main process. */
  env?: Record<string, string>;
};

/** Opaque, runtime-specific handle (e.g. a container id). */
export type BoxRef = string;

export type ExecResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type BoxRuntime = {
  create(spec: BoxSpec): Promise<BoxRef>;
  exec(ref: BoxRef, argv: string[]): Promise<ExecResult>;
  /** Idempotent: destroying an unknown or already-destroyed ref resolves. */
  destroy(ref: BoxRef): Promise<void>;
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
