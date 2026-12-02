export type Capabilities = {
  hibernate: false | "disk" | "memory";
};

export type BoxSpec = {
  namespace: string;
  key: string;
  image: string;
};

/** Opaque, runtime-specific handle (e.g. a container id or snapshot image). */
export type BoxRef = string;

export type ExecResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type BoxRuntime = {
  capabilities: Capabilities;
  create(spec: BoxSpec): Promise<BoxRef>;
  exec(ref: BoxRef, argv: string[]): Promise<ExecResult>;
  /** Idempotent: destroying an unknown or already-destroyed ref resolves. */
  destroy(ref: BoxRef): Promise<void>;
  /** Present when `capabilities.hibernate !== false`. Returns a ref to the hibernated box. */
  hibernate?(ref: BoxRef): Promise<BoxRef>;
  /** Restores a hibernated ref into a running box and returns its new ref. */
  resume?(ref: BoxRef, spec: BoxSpec): Promise<BoxRef>;
};

export { createFakeRuntime } from "./fake.js";
