import { FakeBoxSettings } from "@workspaces/box";
import { AcaBoxSettings } from "@workspaces/box-aca";
import { DockerBoxSettings } from "@workspaces/box-docker";
import { Duration, Labels, NamespaceName } from "@workspaces/contract";
import type { NamespaceDef } from "@workspaces/core";
import { z } from "zod";

/** One member per box package; add new box types here. */
const BoxConfig = z.discriminatedUnion("type", [
  AcaBoxSettings,
  DockerBoxSettings,
  FakeBoxSettings,
]);

const shorthandUnits = {
  d: "D",
  h: "H",
  m: "M",
  s: "S",
} as const;

/** An ISO 8601 duration ("P7D") or shorthand ("7d", "12h", "30m", "45s"), normalized to ISO. */
const Ttl = z.string().transform((value, ctx) => {
  const short = /^(\d+)([dhms])$/.exec(value);
  if (short) {
    const [, n, unit] = short as unknown as [
      string,
      string,
      keyof typeof shorthandUnits,
    ];
    return unit === "d" ? `P${n}D` : `PT${n}${shorthandUnits[unit]}`;
  }
  if (Duration.safeParse(value).success) {
    return value;
  }
  ctx.addIssue({
    code: "custom",
    message: `Expected an ISO 8601 duration ("P7D") or shorthand ("7d", "12h"), got '${value}'`,
  });
  return z.NEVER;
});

/** Like `Ttl`, plus "0", "never" or any zero duration to never hibernate, as `null`. */
const IdleTimeout = z
  .union([
    z.enum([
      "0",
      "never",
    ]),
    Ttl,
  ])
  .transform((value) => (value === "never" || !/[1-9]/.test(value) ? null : value));

const NamespaceConfig = z.strictObject({
  box: BoxConfig,
  defaultTtl: Ttl.default("P14D"),
  idleTimeout: IdleTimeout.default("PT15M"),
  labels: Labels.default({}),
});

export const WorkspacesConfig = z.strictObject({
  namespaces: z
    .record(NamespaceName, NamespaceConfig)
    .refine((namespaces) => Object.keys(namespaces).length > 0, "Declare at least one namespace"),
});
export type WorkspacesConfig = z.infer<typeof WorkspacesConfig>;

/** Validates a parsed config file; throws an Error listing every problem. */
export const parseConfig = (raw: unknown): NamespaceDef[] => {
  const parsed = WorkspacesConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid workspaces config:\n${z.prettifyError(parsed.error)}`);
  }
  return Object.entries(parsed.data.namespaces).map(([name, ns]) => ({
    name,
    ...ns,
  }));
};
