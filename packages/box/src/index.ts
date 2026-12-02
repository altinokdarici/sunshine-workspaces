export type BoxSpec = {
  namespace: string;
  key: string;
  image: string;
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

export { createFakeRuntime } from "./fake.js";
