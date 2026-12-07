import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Message, MessageList, MessageResult, SendMessage } from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { err, ok, type Result } from "./result.js";
import type { Store, Versioned } from "./store.js";

export type MessagesDeps = {
  store: Store;
  now: () => Date;
  /** How often a long-poll re-checks the store. */
  pollIntervalMs?: number;
};

/** A new random box token and the hash stored on the workspace record. */
export const newBoxToken = () => {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    hash: hashToken(token),
  };
};

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

let seq = 0;
/** Sortable id: creation time, a per-process counter, then random bits. */
const newId = (at: Date) =>
  `${at.getTime().toString().padStart(15, "0")}-${(seq++ % 1e6).toString().padStart(6, "0")}-${randomBytes(4).toString("hex")}`;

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

export const createMessages = ({ store, now, pollIntervalMs = 250 }: MessagesDeps) => {
  const exists = async (namespace: string, key: string) =>
    (await store.workspaces.get(namespace, key)) !== undefined;

  /** Returns the running message, or claims the oldest queued one; undefined if none. */
  const claim = async (namespace: string, key: string): Promise<Message | undefined> => {
    for (;;) {
      const all = await store.messages.list(namespace, key);
      const running = all.find((m) => m.value.status === "running");
      if (running) {
        return running.value;
      }
      const queued: Versioned<Message> | undefined = all.find((m) => m.value.status === "queued");
      if (!queued) {
        return undefined;
      }
      const message: Message = {
        ...queued.value,
        status: "running",
        startedAt: now().toISOString(),
      };
      if (await store.messages.update(namespace, key, message, queued.etag)) {
        return message;
      }
    }
  };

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
      return ok(message);
    },

    async list(_ctx: Ctx, namespace: string, key: string): Promise<Result<MessageList>> {
      if (!(await exists(namespace, key))) {
        return err("NotFound", `Workspace '${key}' not found`);
      }
      const items = await store.messages.list(namespace, key);
      return ok({
        items: items.map((m) => m.value),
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
          return ok(message);
        }
        const left = deadline - Date.now();
        if (left <= 0 || ctx.signal?.aborted) {
          return ok(undefined);
        }
        await sleep(Math.min(pollIntervalMs, left), ctx.signal);
      }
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
      if (existing.value.status !== "running") {
        return err("Conflict", `Message '${id}' is ${existing.value.status}, not running`);
      }
      const message: Message = {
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
      };
      if (!(await store.messages.update(namespace, key, message, existing.etag))) {
        return err("Conflict", `Message '${id}' was modified concurrently`);
      }
      return ok(message);
    },
  };
};
