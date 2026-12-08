import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeCredentials } from "./credentials.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, {
      recursive: true,
      force: true,
    });
  }
});

const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), "ws-creds-"));
  roots.push(root);
  return root;
};

describe("writeCredentials gh shim", () => {
  it("skips the shim and leaves PATH alone when no real gh is on PATH", () => {
    const root = scratch();
    const empty = join(root, "empty");
    mkdirSync(empty);
    const env = writeCredentials(join(root, "creds"), "ghs_x", empty);
    expect("PATH" in env).toBe(false);
    expect(existsSync(join(root, "creds", "bin"))).toBe(false);
  });

  it("shims the real gh, skipping the shim dir on PATH", () => {
    const root = scratch();
    const real = join(root, "real");
    mkdirSync(real);
    writeFileSync(join(real, "gh"), '#!/bin/sh\necho "real $GH_TOKEN $*"\n', {
      mode: 0o755,
    });
    const dir = join(root, "creds");
    const bin = join(dir, "bin");
    const env = writeCredentials(dir, "ghs_x", `${bin}${delimiter}${real}`);
    expect(env.PATH?.startsWith(`${bin}${delimiter}`)).toBe(true);
    const out = execFileSync(
      join(bin, "gh"),
      [
        "pr",
        "list",
      ],
      {
        env: {},
      },
    ).toString();
    expect(out).toBe("real ghs_x pr list\n");
  });
});
