import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import type { GithubToken, Message, MessageResult } from "@workspaces/contract";
import { refreshToken, writeCredentials } from "./credentials.js";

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
  /** The host's own state (turn marker, events offset). Defaults to `<workDir>/.ws`. */
  stateDir?: string;
  waitSeconds?: number;
  shipIntervalMs?: number;
  heartbeatMs?: number;
  /** Where per-message GitHub credentials live. Defaults to `<copilotHome>/workspaces-credentials`. */
  credentialsDir?: string;
  /** How often a running message's GitHub token is refreshed (default 45 min). */
  tokenRefreshMs?: number;
  /** First retry delay after a failed refresh (default 30 s), doubling up to 5 min. */
  tokenRetryMs?: number;
  log?: (line: string) => void;
  signal?: AbortSignal;
};

export type Outcome = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

const TAIL = 4000;
const CHUNK = 1024 * 1024;
/** How often events are shipped while a turn runs. */
const SHIP_INTERVAL_MS = 2000;
/** How often a running turn tells the service it is still alive. */
const HEARTBEAT_MS = 30_000;
const TOKEN_REFRESH_MS = 45 * 60_000;
const TOKEN_RETRY_MS = 30_000;
const TOKEN_RETRY_MAX_MS = 5 * 60_000;

export const RESTARTED_ERROR = "lost: the agent host restarted during the turn";

/** A stable UUID (v5-shaped) derived from the workspace, used as the Copilot session id. */
export const sessionIdFor = (workspace: string) => {
  const h = createHash("sha256").update(`workspaces:${workspace}`).digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
};

const run = (
  file: string,
  args: string[],
  cwd: string,
  env: Record<string, string | undefined> = {},
): Promise<Outcome> =>
  new Promise((resolve) => {
    const merged: Record<string, string | undefined> = {
      ...process.env,
      ...env,
    };
    for (const [name, value] of Object.entries(merged)) {
      if (value === undefined) {
        delete merged[name];
      }
    }
    const child = spawn(file, args, {
      cwd,
      env: merged,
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
  const eventsFile = join(opts.copilotHome, "session-state", sessionId, "events.jsonl");
  const stateDir = opts.stateDir ?? join(opts.workDir, ".ws");
  const offsetFile = join(stateDir, "events-offset");
  /** Where boxes made before the state dir kept the offset. */
  const legacyOffsetFile = join(opts.copilotHome, "workspaces-events-offset");
  /** `{messageId}` of the turn in progress; outlives the process, so a restart can tell. */
  const currentFile = join(stateDir, "current.json");
  const writeState = (file: string, content: string) => {
    mkdirSync(stateDir, {
      recursive: true,
    });
    writeFileSync(file, content);
  };
  const readCurrent = (): string | undefined => {
    try {
      return (
        JSON.parse(readFileSync(currentFile, "utf8")) as {
          messageId?: string;
        }
      ).messageId;
    } catch {
      return undefined;
    }
  };

  /** Runs the agent for one prompt. Copilot CLI resumes the same session across turns. */
  const runAgent = async (
    text: string,
    env: Record<string, string | undefined>,
  ): Promise<Outcome> => {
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
        {
          ...env,
          WORKSPACES_SESSION_ID: sessionId,
          COPILOT_HOME: opts.copilotHome,
        },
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
      env,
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

  /** Resolves `true` once the service has the result (or has refused it for good). */
  const report = async (id: string, result: MessageResult): Promise<true> => {
    const res = await fetch(`${base}/messages/${encodeURIComponent(id)}/result`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
      },
      body: JSON.stringify(result),
    });
    // 409: the service already finished it differently (e.g. failed it as lost); nothing to do.
    if (res.status === 409) {
      log(`message ${id}: result dropped (${await res.text()})`);
      return true;
    }
    if (!res.ok) {
      throw new Error(`result: ${res.status} ${await res.text()}`);
    }
    return true;
  };

  /** The message's GitHub App token, or `undefined` when the namespace has no app (404). */
  const githubToken = async (id: string): Promise<string | undefined> => {
    const res = await fetch(`${base}/messages/${encodeURIComponent(id)}/github-token`, {
      headers,
    });
    if (res.status === 404) {
      return undefined;
    }
    if (!res.ok) {
      throw new Error(`github-token: ${res.status} ${await res.text()}`);
    }
    const { token } = (await res.json()) as Partial<GithubToken>;
    if (typeof token !== "string" || !token) {
      throw new Error("github-token: no token in response");
    }
    return token;
  };

  /** Refreshes the token file until `signal` aborts, backing off on failure. */
  const keepFresh = async (id: string, dir: string, signal: AbortSignal) => {
    let delay = opts.tokenRefreshMs ?? TOKEN_REFRESH_MS;
    let backoff = opts.tokenRetryMs ?? TOKEN_RETRY_MS;
    for (;;) {
      await sleep(delay, signal);
      if (signal.aborted) {
        return;
      }
      try {
        const token = await githubToken(id);
        if (token) {
          refreshToken(dir, token);
        }
        delay = opts.tokenRefreshMs ?? TOKEN_REFRESH_MS;
        backoff = opts.tokenRetryMs ?? TOKEN_RETRY_MS;
      } catch (e) {
        log(`github token refresh failed (${(e as Error).message}); retrying in ${backoff}ms`);
        delay = backoff;
        backoff = Math.min(backoff * 2, TOKEN_RETRY_MAX_MS);
      }
    }
  };

  const heartbeat = async (id: string) => {
    const res = await fetch(`${base}/messages/${encodeURIComponent(id)}/heartbeat`, {
      method: "POST",
      headers,
    });
    if (!res.ok) {
      throw new Error(`heartbeat: ${res.status} ${await res.text()}`);
    }
  };

  const readOffset = () => {
    try {
      return (
        Number(readFileSync(existsSync(offsetFile) ? offsetFile : legacyOffsetFile, "utf8")) || 0
      );
    } catch {
      return 0;
    }
  };

  /** Posts new complete lines of the session log (≤ ~1 MB per post), tracking the byte offset on disk. */
  const shipEvents = async () => {
    let offset = readOffset();
    for (;;) {
      const size = await stat(eventsFile).then(
        (s) => s.size,
        () => undefined,
      );
      if (size === undefined) {
        return;
      }
      if (size < offset) {
        offset = 0;
      }
      if (size === offset) {
        return;
      }
      const file = await open(eventsFile, "r");
      let buf: Buffer;
      let end: number;
      try {
        // Grow the read until it holds at least one complete line.
        for (let want = CHUNK; ; want *= 2) {
          const len = Math.min(want, size - offset);
          buf = Buffer.alloc(len);
          await file.read(buf, 0, len, offset);
          end = buf.lastIndexOf(10);
          if (end >= 0 || offset + len >= size) {
            break;
          }
        }
      } finally {
        await file.close();
      }
      if (end < 0) {
        return;
      }
      const lines = buf
        .subarray(0, end)
        .toString("utf8")
        .split("\n")
        .filter((l) => l.trim());
      const res = await fetch(`${base}/events`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          offset,
          lines,
        }),
      });
      if (!res.ok) {
        throw new Error(`events: ${res.status} ${await res.text()}`);
      }
      offset += end + 1;
      writeState(offsetFile, String(offset));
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
    const current = readCurrent();
    if (current === message.id) {
      // Re-delivered after this host restarted mid-turn: the agent died with the old process.
      log(`message ${message.id}: lost in a restart`);
      await retry("events", shipEvents);
      if (
        await retry("report", () =>
          report(message.id, {
            error: RESTARTED_ERROR,
          }),
        )
      ) {
        rmSync(currentFile, {
          force: true,
        });
      }
      return true;
    }
    writeState(
      currentFile,
      JSON.stringify({
        messageId: message.id,
      }),
    );
    log(`message ${message.id}: running`);
    const beat = setInterval(() => {
      heartbeat(message.id).catch((e) => log(`heartbeat failed (${(e as Error).message})`));
    }, opts.heartbeatMs ?? HEARTBEAT_MS);
    let shipping = false;
    const timer = setInterval(() => {
      if (shipping) {
        return;
      }
      shipping = true;
      shipEvents()
        .catch((e) => log(`events failed (${(e as Error).message})`))
        .finally(() => {
          shipping = false;
        });
    }, opts.shipIntervalMs ?? SHIP_INTERVAL_MS);
    const credentials = join(
      opts.credentialsDir ?? join(opts.copilotHome, "workspaces-credentials"),
      message.id,
    );
    const stopRefresh = new AbortController();
    let outcome: Outcome;
    try {
      const token = await githubToken(message.id);
      let env: Record<string, string | undefined> = {};
      if (token) {
        env = writeCredentials(credentials, token);
        void keepFresh(message.id, credentials, stopRefresh.signal);
      }
      outcome = await runAgent(message.text, env);
    } catch (e) {
      outcome = {
        exitCode: 1,
        stdout: "",
        stderr: (e as Error).message,
      };
    } finally {
      stopRefresh.abort();
      rmSync(credentials, {
        recursive: true,
        force: true,
      });
    }
    clearInterval(timer);
    clearInterval(beat);
    while (shipping) {
      await sleep(20);
    }
    await retry("events", shipEvents);
    const result: MessageResult =
      outcome.exitCode === 0
        ? {
            answer: outcome.stdout,
          }
        : {
            error: `exit ${outcome.exitCode}: ${outcome.stderr.slice(-TAIL)}`,
          };
    if (await retry("report", () => report(message.id, result))) {
      rmSync(currentFile, {
        force: true,
      });
    }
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
