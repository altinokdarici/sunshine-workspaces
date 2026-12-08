import { z } from "zod";

export const Labels = z.record(z.string(), z.string());
export type Labels = z.infer<typeof Labels>;

export const NamespaceName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

/** A namespace declared in the server config. Read-only over the API. */
export const Namespace = z.object({
  name: z.string(),
  labels: Labels,
  workspaceCount: z.number().int(),
  /** ISO 8601 duration applied to workspaces created without a `ttl`. */
  defaultTtl: z.string(),
  /** ISO 8601 duration a ready workspace may sit idle before it hibernates; null never hibernates. */
  idleTimeout: z.string().nullable(),
  /** Non-secret summary of the box settings. */
  box: z.object({
    type: z.string(),
  }),
});
export type Namespace = z.infer<typeof Namespace>;

export const ListQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});
export type ListQuery = z.infer<typeof ListQuery>;

export const NamespaceList = z.object({
  items: z.array(Namespace),
  nextCursor: z.string().optional(),
});
export type NamespaceList = z.infer<typeof NamespaceList>;

export const WorkspaceKey = z.string().regex(/^[A-Za-z0-9._:-]{1,256}$/);

/** ISO 8601 duration with days and/or time parts, e.g. "P14D", "PT12H", "P1DT30M". */
export const Duration = z
  .string()
  .regex(/^P(?!$)(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?$/, "Expected an ISO 8601 duration");

export const WorkspaceState = z.enum([
  "creating",
  "ready",
  "running",
  "hibernating",
  "hibernated",
  "resuming",
  "deleting",
  "failed",
]);
export type WorkspaceState = z.infer<typeof WorkspaceState>;

export const Workspace = z.object({
  key: z.string(),
  state: WorkspaceState,
  image: z.string(),
  ttl: z.string(),
  labels: Labels,
  pendingMessages: z.number().int(),
  createdAt: z.string(),
  lastActiveAt: z.string(),
  expiresAt: z.string(),
  error: z
    .object({
      title: z.string(),
      detail: z.string().optional(),
    })
    .optional(),
});
export type Workspace = z.infer<typeof Workspace>;

export const CreateWorkspace = z.object({
  ttl: Duration.optional(),
  labels: Labels.optional(),
});
export type CreateWorkspace = z.infer<typeof CreateWorkspace>;

export const UpdateWorkspace = z.object({
  ttl: Duration.optional(),
  labels: Labels.optional(),
});
export type UpdateWorkspace = z.infer<typeof UpdateWorkspace>;

export const WorkspaceListQuery = z.object({
  state: WorkspaceState.optional(),
  prefix: z.string().optional(),
  label: z.array(z.string().regex(/^[^=]+=/, "Expected name=value")).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type WorkspaceListQuery = z.infer<typeof WorkspaceListQuery>;

export const WorkspaceSummary = Workspace.pick({
  key: true,
  state: true,
  labels: true,
  pendingMessages: true,
  createdAt: true,
  lastActiveAt: true,
  expiresAt: true,
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

export const WorkspaceList = z.object({
  items: z.array(WorkspaceSummary),
  nextCursor: z.string().optional(),
});
export type WorkspaceList = z.infer<typeof WorkspaceList>;

export const MessageStatus = z.enum([
  "queued",
  "running",
  "done",
  "failed",
]);
export type MessageStatus = z.infer<typeof MessageStatus>;

export const Message = z.object({
  id: z.string(),
  text: z.string(),
  status: MessageStatus,
  answer: z.string().optional(),
  error: z.string().optional(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  /** Last sign of life from the agent host while running (claim or heartbeat). */
  heartbeatAt: z.string().optional(),
  finishedAt: z.string().optional(),
});
export type Message = z.infer<typeof Message>;

export const SendMessage = z.object({
  text: z.string().min(1).max(100_000),
});
export type SendMessage = z.infer<typeof SendMessage>;

export const MessageList = z.object({
  items: z.array(Message),
});
export type MessageList = z.infer<typeof MessageList>;

/** Internal API: the agent host reports a message's outcome. */
export const MessageResult = z.union([
  z.strictObject({
    answer: z.string(),
  }),
  z.strictObject({
    error: z.string(),
  }),
]);
export type MessageResult = z.infer<typeof MessageResult>;

export const NextMessageQuery = z.object({
  wait: z.coerce.number().int().min(0).max(30).default(0),
});

/** Internal API: new complete lines of the agent's session log, read from `offset` in the box. */
export const SessionEvents = z.object({
  offset: z.number().int().min(0),
  lines: z.array(z.string()).max(100_000),
});
export type SessionEvents = z.infer<typeof SessionEvents>;

export const SessionQuery = z.object({
  offset: z.coerce.number().int().min(0).default(0),
});

/** A page of the redacted session log. `offset` and `nextOffset` count lines. */
export const SessionPage = z.object({
  lines: z.array(z.string()),
  nextOffset: z.number().int(),
  more: z.boolean(),
});
export type SessionPage = z.infer<typeof SessionPage>;

/** Error prefix for messages the service gave up on because the agent went away. */
export const LOST_PREFIX = "lost:";

/** The marker the service writes when a message is claimed; boxes may not send it. */
export const TURN_EVENT = "workspaces.turn";

export const Problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
});
export type Problem = z.infer<typeof Problem>;
