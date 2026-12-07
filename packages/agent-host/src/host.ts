import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Message, MessageResult } from "@workspaces/contract";

export type HostOptions = {
  /** Base URL of the Workspaces Service as reachable from the box. */
  url: string;
  token: string;
  /** `<namespace>/<key>`. */
  workspace: string;
  /** Shell snippet run instead of Copilot CLI; the prompt is `$1`. */
  agentCmd?: string | undefined;
  /** Where the session marker lives (COPILOT_HOME). */
  copilotHome: string;
  workDir: string;
  waitSeconds?: number;
  log?: (line: string) => void;
  signal?: AbortSignal;
};

export type Outcome = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

const TAIL = 4000;

/** A stable UUID (v5-shaped) derived from the workspace, used as the Copilot session id. */
export const sessionIdFor = (workspace: string) => {
  const h = createHash("sha256").update(`workspaces:${workspace}`).digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
};

const run = (file: string, args: string[], cwd: string): Promise<Outcome> =>
  new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      stdio: [
        "ignore",
        "pipe",
        "pipe",
      ],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e) =>
      resolve({
        exitCode: 127,
        stdout: "",
        stderr: String(e),
      }),
    );
    child.on("close", (code) =>
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      {
        once: true,
      },
    );
  });

export const createAgentHost = (opts: HostOptions) => {
  const log = opts.log ?? ((line: string) => console.log(line));
  const [namespace = "", key = ""] = opts.workspace.split("/");
  const base = `${opts.url.replace(/\/$/, "")}/internal/v1/namespaces/${encodeURIComponent(namespace)}/workspaces/${encodeURIComponent(key)}`;
  const headers = {
    authorization: `Bearer ${opts.token}`,
  };
  const sessionId = sessionIdFor(opts.workspace);
  const marker = join(opts.copilotHome, "workspaces-session-started");

  /** Runs the agent for one prompt. Copilot CLI resumes the same session across turns. */
  const runAgent = async (text: string): Promise<Outcome> => {
    if (opts.agentCmd) {
      return run(
        "sh",
        [
          "-c",
          opts.agentCmd,
          "agent",
          text,
        ],
        opts.workDir,
      );
    }
    const started = existsSync(marker);
    const outcome = await run(
      "copilot",
      [
        "-p",
        text,
        "--allow-all",
        "--no-ask-user",
        "--no-auto-update",
        "--silent",
        ...(started
          ? [
              // --resume takes an optional value, so attach it.
              `--resume=${sessionId}`,
            ]
          : [
              "--session-id",
              sessionId,
            ]),
      ],
      opts.workDir,
    );
    if (!started && outcome.exitCode === 0) {
      mkdirSync(opts.copilotHome, {
        recursive: true,
      });
      writeFileSync(marker, sessionId);
    }
    return outcome;
  };

  const next = async (): Promise<Message | undefined> => {
    const res = await fetch(`${base}/messages/next?wait=${opts.waitSeconds ?? 25}`, {
      headers,
      ...(opts.signal
        ? {
            signal: opts.signal,
          }
        : {}),
    });
    if (res.status === 204) {
      return undefined;
    }
    if (!res.ok) {
      throw new Error(`next: ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as Message;
  };

  const report = async (id: string, result: MessageResult) => {
    const res = await fetch(`${base}/messages/${encodeURIComponent(id)}/result`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
      },
      body: JSON.stringify(result),
    });
    // 409: already finished (e.g. reported before a restart); nothing to do.
    if (!res.ok && res.status !== 409) {
      throw new Error(`result: ${res.status} ${await res.text()}`);
    }
  };

  /** Retries `fn` with exponential backoff until it succeeds or the host stops. */
  const retry = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
    for (let attempt = 0; !opts.signal?.aborted; attempt++) {
      try {
        return await fn();
      } catch (e) {
        if (opts.signal?.aborted) {
          break;
        }
        const delay = Math.min(30_000, 500 * 2 ** attempt);
        log(`${what} failed (${(e as Error).message}); retrying in ${delay}ms`);
        await sleep(delay, opts.signal);
      }
    }
    return undefined;
  };

  /** Handles at most one message. Returns whether one was handled. */
  const step = async (): Promise<boolean> => {
    const message = await retry("poll", next);
    if (!message) {
      return false;
    }
    log(`message ${message.id}: running`);
    const outcome = await runAgent(message.text);
    const result: MessageResult =
      outcome.exitCode === 0
        ? {
            answer: outcome.stdout,
          }
        : {
            error: `exit ${outcome.exitCode}: ${outcome.stderr.slice(-TAIL)}`,
          };
    await retry("report", () => report(message.id, result));
    log(`message ${message.id}: ${"answer" in result ? "done" : "failed"}`);
    return true;
  };

  return {
    step,
    async run() {
      while (!opts.signal?.aborted) {
        await step();
      }
    },
  };
};
