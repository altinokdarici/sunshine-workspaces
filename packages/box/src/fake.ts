import { z } from "zod";
import type { BoxRef, BoxRuntime, BoxSpec, ExecResult } from "./index.js";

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
 * In-memory runtime for tests. Supports a tiny command set:
 * `echo ...`, `write <path> <content>`, `cat <path>`, `exit <code>`.
 */
export const createFakeRuntime = (): BoxRuntime & {
  boxes: ReadonlyMap<BoxRef, FakeBox>;
} => {
  const boxes = new Map<BoxRef, FakeBox>();
  let seq = 0;

  const get = (ref: BoxRef): FakeBox => {
    const box = boxes.get(ref);
    if (!box) {
      throw new Error(`no box: ${ref}`);
    }
    return box;
  };

  const run = (box: FakeBox, argv: string[]): ExecResult => {
    const [cmd, ...args] = argv;
    switch (cmd) {
      case "echo":
        return {
          exitCode: 0,
          stdout: `${args.join(" ")}\n`,
          stderr: "",
        };
      case "write":
        box.files.set(args[0] ?? "", args.slice(1).join(" "));
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
        };
      case "cat": {
        const content = box.files.get(args[0] ?? "");
        return content === undefined
          ? {
              exitCode: 1,
              stdout: "",
              stderr: `cat: ${args[0]}: No such file\n`,
            }
          : {
              exitCode: 0,
              stdout: content,
              stderr: "",
            };
      }
      case "exit":
        return {
          exitCode: Number(args[0] ?? 0),
          stdout: "",
          stderr: "",
        };
      default:
        return {
          exitCode: 127,
          stdout: "",
          stderr: `${cmd}: not found\n`,
        };
    }
  };

  return {
    boxes,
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
    async exec(ref, argv) {
      return run(get(ref), argv);
    },
    async destroy(ref) {
      boxes.delete(ref);
    },
  };
};
