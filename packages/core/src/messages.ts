import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  LOST_PREFIX,
  type Message,
  type MessageList,
  type MessageResult,
  type MessageTimings,
  type SendMessage,
  type SessionPage,
  TURN_EVENT,
} from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { newId } from "./ids.js";
import { touch } from "./lifecycle.js";
import { notify, type Observer } from "./observer.js";
import { redactLine } from "./redact.js";
import { err, ok, type Result } from "./result.js";
import type { Store, StoredMessage, Versioned } from "./store.js";
import { buildUsage, parseEvent, type SessionEvent } from "./usage.js";

export type MessagesDeps = {
  store: Store;
  now: () => Date;
  /** How often a long-poll re-checks the store. */
  pollIntervalMs?: number;
  /** A running message with no heartbeat for this long is failed as lost. */
  lostAfterMs?: number;
  /** Called after a message is queued, e.g. to wake a hibernated box. */
  onQueued?: (namespace: string, key: string) => void;
  observer?: Observer;
};

export const LOST_ERROR = `${LOST_PREFIX} the agent stopped responding`;

/** A new random box token and the hash stored on the workspace record. */
export const newBoxToken = () => {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    hash: hashToken(token),
  };
};

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The wire message, without internal fields. */
export const wireMessage = ({ sessionOffset: _o, ...message }: StoredMessage): Message => message;

const span = (from?: string, to?: string) =>
  from && to ? Math.max(0, Date.parse(to) - Date.parse(from)) : undefined;

export const timingsOf = (m: Message): MessageTimings => {
  const timings: MessageTimings = {};
  const queueMs = span(m.createdAt, m.startedAt);
  const runMs = span(m.startedAt, m.finishedAt);
  const wallMs = span(m.createdAt, m.finishedAt);
  if (queueMs !== undefined) {
    timings.queueMs = queueMs;
  }
  if (runMs !== undefined) {
    timings.runMs = runMs;
  }
  if (wallMs !== undefined) {
    timings.wallMs = wallMs;
  }
  return timings;
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, {
      once: true,
    });
  });

export const createMessages = ({
  store,
  now,
  pollIntervalMs = 250,
  lostAfterMs = 120_000,
  onQueued,
  observer,
}: MessagesDeps) => {
  const exists = async (namespace: string, key: string) =>
    (await store.workspaces.get(namespace, key)) !== undefined;

  /** Returns the running message, or claims the oldest queued one; undefined if none. */
  const claim = async (namespace: string, key: string): Promise<StoredMessage | undefined> => {
    for (;;) {
      const all = await store.messages.list(namespace, key);
      const running = all.find((m) => m.value.status === "running");
      if (running) {
        return running.value;
      }
      const queued: Versioned<StoredMessage> | undefined = all.find(
        (m) => m.value.status === "queued",
      );
      if (!queued) {
        return undefined;
      }
      const at = now().toISOString();
      const message: StoredMessage = {
        ...queued.value,
        status: "running",
        startedAt: at,
        heartbeatAt: at,
        sessionOffset: await store.session.count(namespace, key),
      };
      if (await store.messages.update(namespace, key, message, queued.etag)) {
        // Starts the turn in the session log, before any of the agent's events for it.
        await store.session.append(namespace, key, [
          JSON.stringify({
            type: TURN_EVENT,
            messageId: message.id,
            ts: message.startedAt,
          }),
        ]);
        return message;
      }
    }
  };

  /** The session events of a message: the lines after its turn marker, up to the next one. */
  const eventsOf = async (
    namespace: string,
    key: string,
    message: StoredMessage,
  ): Promise<SessionEvent[]> => {
    if (message.sessionOffset === undefined) {
      return [];
    }
    const events: SessionEvent[] = [];
    let offset = message.sessionOffset;
    let inTurn = false;
    for (;;) {
      const page = await store.session.read(namespace, key, offset, 2 * 1024 * 1024);
      for (const line of page.lines) {
        const event = parseEvent(line);
        if (!event) {
          continue;
        }
        if (event.type === TURN_EVENT) {
          if (inTurn) {
            return events;
          }
          inTurn =
            (
              event as {
                messageId?: unknown;
              }
            ).messageId === message.id;
        } else if (inTurn) {
          events.push(event);
        }
      }
      if (!page.more) {
        return events;
      }
      offset = page.nextOffset;
    }
  };

  /** `message` finished: adds its timings and usage. */
  const finish = async (
    namespace: string,
    key: string,
    message: StoredMessage,
  ): Promise<{
    message: StoredMessage;
    events: SessionEvent[];
  }> => {
    const events = await eventsOf(namespace, key, message);
    const usage = buildUsage(events);
    return {
      events,
      message: {
        ...message,
        timings: timingsOf(message),
        ...(usage
          ? {
              usage,
            }
          : {}),
      },
    };
  };

  const finished = (
    namespace: string,
    key: string,
    message: StoredMessage,
    events: SessionEvent[],
  ) =>
    notify(() =>
      observer?.messageFinished?.({
        namespace,
        key,
        message: wireMessage(message),
        events,
      }),
    );

  return {
    async send(
      _ctx: Ctx,
      namespace: string,
      key: string,
      input: SendMessage,
    ): Promise<Result<Message>> {
      if (!(await exists(namespace, key))) {
        return err("NotFound", `Workspace '${key}' not found`);
      }
      const at = now();
      const message: Message = {
        id: newId(at),
        text: input.text,
        status: "queued",
        createdAt: at.toISOString(),
      };
      if (!(await store.messages.create(namespace, key, message))) {
        return err("Conflict", "Message id collision; retry");
      }
      // Changes the workspace etag, so a concurrent idle-hibernate check can't miss this message.
      await touch(store, now, namespace, key);
      onQueued?.(namespace, key);
      return ok(wireMessage(message));
    },

    async list(_ctx: Ctx, namespace: string, key: string): Promise<Result<MessageList>> {
      if (!(await exists(namespace, key))) {
        return err("NotFound", `Workspace '${key}' not found`);
      }
      const items = await store.messages.list(namespace, key);
      return ok({
        items: items.map((m) => wireMessage(m.value)),
      });
    },

    /** Checks a box token against the hash on the workspace record. */
    async authorize(
      _ctx: Ctx,
      namespace: string,
      key: string,
      token: string | undefined,
    ): Promise<Result<void>> {
      const workspace = await store.workspaces.get(namespace, key);
      const expected = workspace?.value.tokenHash;
      if (!token || !expected) {
        return err("Unauthorized", "Invalid box token");
      }
      const a = Buffer.from(hashToken(token), "hex");
      const b = Buffer.from(expected, "hex");
      return a.length === b.length && timingSafeEqual(a, b)
        ? ok(undefined)
        : err("Unauthorized", "Invalid box token");
    },

    /**
     * Long-poll for the agent host: the running message if there is one (so a
     * restarted host resumes it), else the oldest queued message claimed as
     * running. Resolves `undefined` once `waitMs` passes or `ctx.signal` aborts.
     */
    async next(
      ctx: Ctx,
      namespace: string,
      key: string,
      waitMs: number,
    ): Promise<Result<Message | undefined>> {
      const deadline = Date.now() + waitMs;
      for (;;) {
        const message = await claim(namespace, key);
        if (message) {
          return ok(wireMessage(message));
        }
        const left = deadline - Date.now();
        if (left <= 0 || ctx.signal?.aborted) {
          return ok(undefined);
        }
        await sleep(Math.min(pollIntervalMs, left), ctx.signal);
      }
    },

    /** Appends the box's session-log lines, redacted. Turn markers from the box are dropped. */
    async appendEvents(
      _ctx: Ctx,
      namespace: string,
      key: string,
      lines: string[],
    ): Promise<
      Result<{
        accepted: number;
      }>
    > {
      if (!(await exists(namespace, key))) {
        return err("NotFound", `Workspace '${key}' not found`);
      }
      const kept = lines.flatMap((line) => redactLine(line, TURN_EVENT) ?? []);
      await store.session.append(namespace, key, kept);
      return ok({
        accepted: kept.length,
      });
    },

    /** Up to 2 MiB of the session log from line `offset`. */
    async session(
      _ctx: Ctx,
      namespace: string,
      key: string,
      offset: number,
    ): Promise<Result<SessionPage>> {
      if (!(await exists(namespace, key))) {
        return err("NotFound", `Workspace '${key}' not found`);
      }
      return ok(await store.session.read(namespace, key, offset, 2 * 1024 * 1024));
    },

    /** The agent host is still working on a running message. */
    async heartbeat(
      _ctx: Ctx,
      namespace: string,
      key: string,
      id: string,
    ): Promise<Result<Message>> {
      for (;;) {
        const existing = await store.messages.get(namespace, key, id);
        if (!existing) {
          return err("NotFound", `Message '${id}' not found`);
        }
        if (existing.value.status !== "running") {
          return err("Conflict", `Message '${id}' is ${existing.value.status}, not running`);
        }
        const message: StoredMessage = {
          ...existing.value,
          heartbeatAt: now().toISOString(),
        };
        if (await store.messages.update(namespace, key, message, existing.etag)) {
          return ok(wireMessage(message));
        }
      }
    },

    /**
     * Fails running messages with no heartbeat for `lostAfterMs`: the agent
     * host died (and its agent with it). Returns how many were failed.
     */
    async sweepLost(_ctx: Ctx, namespaces: Iterable<string>): Promise<Result<number>> {
      const cutoff = now().getTime() - lostAfterMs;
      let failed = 0;
      for (const namespace of namespaces) {
        let after: string | undefined;
        for (;;) {
          const page = await store.workspaces.list(namespace, {
            after,
            limit: 100,
          });
          for (const workspace of page) {
            for (const m of await store.messages.list(namespace, workspace.key)) {
              const seen = Date.parse(
                m.value.heartbeatAt ?? m.value.startedAt ?? m.value.createdAt,
              );
              if (m.value.status !== "running" || seen > cutoff) {
                continue;
              }
              const { message, events } = await finish(namespace, workspace.key, {
                ...m.value,
                status: "failed",
                error: LOST_ERROR,
                finishedAt: now().toISOString(),
              });
              if (await store.messages.update(namespace, workspace.key, message, m.etag)) {
                failed++;
                finished(namespace, workspace.key, message, events);
              }
            }
          }
          after = page.at(-1)?.key;
          if (page.length < 100) {
            break;
          }
        }
      }
      return ok(failed);
    },

    async complete(
      _ctx: Ctx,
      namespace: string,
      key: string,
      id: string,
      result: MessageResult,
    ): Promise<Result<Message>> {
      const existing = await store.messages.get(namespace, key, id);
      if (!existing) {
        return err("NotFound", `Message '${id}' not found`);
      }
      // A retried post of the same result (e.g. the first reply was lost) succeeds again.
      const same =
        "answer" in result
          ? existing.value.status === "done" && existing.value.answer === result.answer
          : existing.value.status === "failed" && existing.value.error === result.error;
      if (same) {
        return ok(wireMessage(existing.value));
      }
      if (existing.value.status !== "running") {
        return err("Conflict", `Message '${id}' is ${existing.value.status}, not running`);
      }
      const { message, events } = await finish(namespace, key, {
        ...existing.value,
        ...("answer" in result
          ? {
              status: "done",
              answer: result.answer,
            }
          : {
              status: "failed",
              error: result.error,
            }),
        finishedAt: now().toISOString(),
      });
      if (!(await store.messages.update(namespace, key, message, existing.etag))) {
        return err("Conflict", `Message '${id}' was modified concurrently`);
      }
      await touch(store, now, namespace, key);
      finished(namespace, key, message, events);
      return ok(wireMessage(message));
    },
  };
};
