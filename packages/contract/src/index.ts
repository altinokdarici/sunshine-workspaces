import { z } from "zod";

export const Labels = z.record(z.string(), z.string());
export type Labels = z.infer<typeof Labels>;

export const NamespaceName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

export const Namespace = z.object({
  name: z.string(),
  labels: Labels,
  workspaceCount: z.number().int(),
  createdAt: z.string(),
});
export type Namespace = z.infer<typeof Namespace>;

export const CreateNamespace = z.object({
  labels: Labels.optional(),
});
export type CreateNamespace = z.infer<typeof CreateNamespace>;

export const UpdateNamespace = z.object({
  labels: Labels.optional(),
});
export type UpdateNamespace = z.infer<typeof UpdateNamespace>;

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

export const Problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
});
export type Problem = z.infer<typeof Problem>;
