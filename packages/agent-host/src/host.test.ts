import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Message } from "@workspaces/contract";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentHost, RESTARTED_ERROR, sessionIdFor } from "./host.js";

type Call = {
  method: string;
  url: string;
  auth: string | undefined;
  body: string;
};

const json = (body: unknown) => (_req: IncomingMessage, res: ServerResponse) =>
  res
    .writeHead(200, {
      "content-type": "application/json",
    })
    .end(JSON.stringify(body));

/** A fake Workspaces Service: replies from `script` in order, then 204. */
const fakeService = async (
  script: ((req: IncomingMessage, res: ServerResponse, body: string) => void)[],
  githubTokens: string[] = [],
) => {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      // Token fetches are answered from `githubTokens` and not recorded.
      if (req.url?.endsWith("/github-token")) {
        const token = githubTokens.length > 1 ? githubTokens.shift() : githubTokens[0];
        if (token) {
          json({
            token,
            expiresAt: "2026-01-01T01:00:00Z",
          })(req, res);
        } else {
          res.writeHead(404).end();
        }
        return;
      }
      calls.push({
        method: req.method ?? "",
        url: req.url ?? "",
        auth: req.headers.authorization,
        body,
      });
      // Heartbeats are answered without consuming the script.
      const handler = req.url?.endsWith("/heartbeat") ? undefined : script.shift();
      if (handler) {
        handler(req, res, body);
      } else {
        res.writeHead(204).end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    calls,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((r) => server.close(r)),
  };
};

const message = (text: string): Message => ({
  id: "m1",
  text,
  status: "running",
  createdAt: new Date(0).toISOString(),
});

const scratch = join(import.meta.dirname, "../node_modules/.scratch");
mkdirSync(scratch, {
  recursive: true,
});
const tempDir = (prefix: string) => mkdtempSync(join(scratch, prefix));

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) {
    await c();
  }
});

const setup = async (
  script: Parameters<typeof fakeService>[0],
  agentCmd: string | undefined,
  extra: {
    path?: string;
    githubTokens?: string[];
  } = {},
) => {
  const svc = await fakeService(script, extra.githubTokens);
  const home = tempDir("home-");
  cleanups.push(svc.close, () =>
    rmSync(home, {
      recursive: true,
      force: true,
    }),
  );
  if (extra.path) {
    const old = process.env.PATH;
    process.env.PATH = `${extra.path}:${old}`;
    cleanups.push(() => {
      process.env.PATH = old;
    });
  }
  const host = createAgentHost({
    url: svc.url,
    token: "tok",
    workspace: "ns/k1",
    agentCmd,
    copilotHome: home,
    workDir: home,
    waitSeconds: 1,
    heartbeatMs: 50,
    tokenRefreshMs: 100,
    log: () => undefined,
  });
  return {
    svc,
    host,
    home,
  };
};

describe("agent host", () => {
  it("claims a message, runs the agent and posts its stdout", async () => {
    const { svc, host } = await setup(
      [
        json(message("hello")),
        json({}),
      ],
      'echo "answer: $1"',
    );
    expect(await host.step()).toBe(true);
    expect(svc.calls[0]).toMatchObject({
      method: "GET",
      url: "/internal/v1/namespaces/ns/workspaces/k1/messages/next?wait=1",
      auth: "Bearer tok",
    });
    expect(svc.calls[1]).toMatchObject({
      method: "POST",
      url: "/internal/v1/namespaces/ns/workspaces/k1/messages/m1/result",
    });
    expect(JSON.parse(svc.calls[1]?.body ?? "")).toEqual({
      answer: "answer: hello\n",
    });
  });

  it("reports a non-zero exit as an error with the stderr tail", async () => {
    const { svc, host } = await setup(
      [
        json(message("x")),
        json({}),
      ],
      "echo boom >&2; exit 3",
    );
    await host.step();
    expect(JSON.parse(svc.calls[1]?.body ?? "")).toEqual({
      error: "exit 3: boom\n",
    });
  });

  it("returns false when no message arrives", async () => {
    const { host } = await setup([], "true");
    expect(await host.step()).toBe(false);
  });

  it("retries after a server error", async () => {
    const { svc, host } = await setup(
      [
        (_req, res) => res.writeHead(503).end(),
        json(message("again")),
        json({}),
      ],
      'echo "$1"',
    );
    expect(await host.step()).toBe(true);
    expect(svc.calls.map((c) => c.method)).toEqual([
      "GET",
      "GET",
      "POST",
    ]);
  });

  it("ships new complete session-log lines by byte offset", async () => {
    const write =
      'd="$COPILOT_HOME/session-state/$WORKSPACES_SESSION_ID"; mkdir -p "$d"; ' +
      'printf \'{"type":"user.message","id":"%s"}\\n{"partial":\' "$1" >> "$d/events.jsonl"';
    const { svc, host, home } = await setup(
      [
        json(message("a")),
        json({}),
        json({}),
        json(message("b")),
        json({}),
        json({}),
      ],
      write,
    );
    await host.step();
    await host.step();
    const events = svc.calls
      .filter((c) => c.url.endsWith("/events"))
      .map((c) => JSON.parse(c.body));
    expect(events).toEqual([
      {
        offset: 0,
        lines: [
          '{"type":"user.message","id":"a"}',
        ],
      },
      {
        offset: 33,
        lines: [
          '{"partial":{"type":"user.message","id":"b"}',
        ],
      },
    ]);
    expect(readFileSync(join(home, ".ws", "events-offset"), "utf8")).toBe("77");
  });

  it("starts the Copilot session on the first turn and resumes it later", async () => {
    // A stand-in `copilot` that prints its arguments.
    const bin = tempDir("bin-");
    cleanups.push(() =>
      rmSync(bin, {
        recursive: true,
        force: true,
      }),
    );
    writeFileSync(join(bin, "copilot"), '#!/bin/sh\necho "$@"\n');
    chmodSync(join(bin, "copilot"), 0o755);

    const { svc, host, home } = await setup(
      [
        json(message("one")),
        json({}),
        json(message("two")),
        json({}),
      ],
      undefined,
      {
        path: bin,
      },
    );
    await host.step();
    await host.step();
    const id = sessionIdFor("ns/k1");
    expect(JSON.parse(svc.calls[1]?.body ?? "").answer).toBe(
      `-p one --allow-all --no-ask-user --no-auto-update --silent --session-id ${id}\n`,
    );
    expect(JSON.parse(svc.calls[3]?.body ?? "").answer).toBe(
      `-p two --allow-all --no-ask-user --no-auto-update --silent --resume=${id}\n`,
    );
    expect(readFileSync(join(home, "workspaces-session-started"), "utf8")).toBe(id);
  });

  it("fails a turn re-delivered after a restart instead of running it again", async () => {
    const { svc, host, home } = await setup(
      [
        json(message("one")),
        json({}),
        json({
          ...message("two"),
          id: "m2",
        }),
        json({}),
      ],
      'touch "ran-$1"; echo "$1"',
    );
    mkdirSync(join(home, ".ws"));
    writeFileSync(
      join(home, ".ws", "current.json"),
      JSON.stringify({
        messageId: "m1",
      }),
    );
    await host.step();
    expect(existsSync(join(home, "ran-one"))).toBe(false);
    expect(svc.calls[1]).toMatchObject({
      url: "/internal/v1/namespaces/ns/workspaces/k1/messages/m1/result",
    });
    expect(JSON.parse(svc.calls[1]?.body ?? "")).toEqual({
      error: RESTARTED_ERROR,
    });
    expect(existsSync(join(home, ".ws", "current.json"))).toBe(false);

    // The loop carries on with the next message as usual.
    await host.step();
    expect(existsSync(join(home, "ran-two"))).toBe(true);
    expect(existsSync(join(home, ".ws", "current.json"))).toBe(false);
  });

  it("marks the turn in progress and heartbeats while it runs", async () => {
    const { svc, host, home } = await setup(
      [
        json(message("x")),
        json({}),
      ],
      "cat .ws/current.json > seen; sleep 0.3; echo ok",
    );
    await host.step();
    expect(JSON.parse(readFileSync(join(home, "seen"), "utf8"))).toEqual({
      messageId: "m1",
    });
    expect(svc.calls.some((c) => c.url.endsWith("/messages/m1/heartbeat"))).toBe(true);
  });

  it("retries the result until the service is back", async () => {
    const { svc, host } = await setup(
      [
        json(message("x")),
        (_req, res) => res.writeHead(503).end(),
        (_req, res) => res.writeHead(502).end(),
        json({}),
      ],
      "echo ok",
    );
    await host.step();
    expect(svc.calls.filter((c) => c.url.endsWith("/result"))).toHaveLength(3);
  });

  it("drops a result the service refuses with 409", async () => {
    const { svc, host, home } = await setup(
      [
        json(message("x")),
        (_req, res) => res.writeHead(409).end("lost"),
      ],
      "echo ok",
    );
    expect(await host.step()).toBe(true);
    expect(svc.calls.filter((c) => c.url.endsWith("/result"))).toHaveLength(1);
    expect(existsSync(join(home, ".ws", "current.json"))).toBe(false);
  });

  it("hands the agent GitHub App credentials via files, refreshes and removes them", async () => {
    const old = process.env.COPILOT_GITHUB_TOKEN;
    process.env.COPILOT_GITHUB_TOKEN = "leaked";
    cleanups.push(() => {
      process.env.COPILOT_GITHUB_TOKEN = old;
    });
    const { svc, host, home } = await setup(
      [
        json(message("hi")),
        json({}),
      ],
      [
        'echo "env=[$COPILOT_GITHUB_TOKEN$GH_TOKEN$GITHUB_TOKEN]"',
        'echo "askpass=$("$CAPI_OAUTH_TOKEN_ASKPASS")"',
        'test "$GITHUB_ASKPASS" = "$CAPI_OAUTH_TOKEN_ASKPASS" && echo same',
        'dir=$(dirname "$GITHUB_ASKPASS")',
        'stat -c "%a" "$dir" "$dir/token" "$dir/askpass"',
        'printf "protocol=https\\nhost=github.com\\n\\n" | git credential fill',
        "sleep 0.4",
        'echo "refreshed=$("$GITHUB_ASKPASS")"',
        'echo "dir=$dir"',
      ].join("; "),
      {
        githubTokens: [
          "ghs_one",
          "ghs_two",
        ],
      },
    );
    expect(await host.step()).toBe(true);
    const result = svc.calls.find((c) => c.url.endsWith("/result"));
    const answer = (
      JSON.parse(result?.body ?? "{}") as {
        answer: string;
      }
    ).answer;
    expect(answer).toContain("env=[]");
    expect(answer).toContain("askpass=ghs_one");
    expect(answer).toContain("same");
    expect(answer).toMatch(/700\n600\n700/);
    expect(answer).toContain("username=x-access-token\npassword=ghs_one");
    expect(answer).toContain("refreshed=ghs_two");
    const dir = /dir=(.*)/.exec(answer)?.[1] ?? "";
    expect(dir.startsWith(home)).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it("keeps the inherited token when the namespace has no GitHub App", async () => {
    const old = process.env.COPILOT_GITHUB_TOKEN;
    process.env.COPILOT_GITHUB_TOKEN = "pat";
    cleanups.push(() => {
      process.env.COPILOT_GITHUB_TOKEN = old;
    });
    const { svc, host } = await setup(
      [
        json(message("hi")),
        json({}),
      ],
      'echo "$COPILOT_GITHUB_TOKEN [$GITHUB_ASKPASS]"',
    );
    await host.step();
    const result = svc.calls.find((c) => c.url.endsWith("/result"));
    expect(JSON.parse(result?.body ?? "{}")).toEqual({
      answer: "pat []\n",
    });
  });
});
