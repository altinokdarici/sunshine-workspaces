import type { BoxRef, BoxRuntime, BoxSpec, ExecResult } from "./index.js";

type FakeBox = {
  spec: BoxSpec;
  state: "running" | "hibernated";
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

  const get = (ref: BoxRef, state: FakeBox["state"]): FakeBox => {
    const box = boxes.get(ref);
    if (!box || box.state !== state) {
      throw new Error(`no ${state} box: ${ref}`);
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
    capabilities: {
      hibernate: "disk",
    },
    async create(spec) {
      const ref = `fake-${++seq}`;
      boxes.set(ref, {
        spec: {
          ...spec,
        },
        state: "running",
        files: new Map(),
      });
      return ref;
    },
    async exec(ref, argv) {
      return run(get(ref, "running"), argv);
    },
    async destroy(ref) {
      boxes.delete(ref);
    },
    async hibernate(ref) {
      const box = get(ref, "running");
      boxes.delete(ref);
      const snap = `fake-snap-${++seq}`;
      boxes.set(snap, {
        ...box,
        state: "hibernated",
      });
      return snap;
    },
    async resume(ref, spec) {
      const box = get(ref, "hibernated");
      boxes.delete(ref);
      const next = `fake-${++seq}`;
      boxes.set(next, {
        spec: {
          ...spec,
        },
        state: "running",
        files: new Map(box.files),
      });
      return next;
    },
  };
};
