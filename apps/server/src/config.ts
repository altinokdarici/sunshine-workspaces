import { FakeBoxSettings } from "@workspaces/box";
import { AcaBoxSettings } from "@workspaces/box-aca";
import { DockerBoxSettings } from "@workspaces/box-docker";
import { Duration, Labels, NamespaceName } from "@workspaces/contract";
import type { GithubAppDef, NamespaceDef } from "@workspaces/core";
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

/** Where a secret lives; config never holds the secret itself. */
const SecretRef = z.union([
  z.strictObject({
    env: z.string().min(1),
  }),
  z.strictObject({
    file: z.string().min(1),
  }),
]);
export type SecretRef = z.infer<typeof SecretRef>;

const GithubAppConfig = z.strictObject({
  appId: z.number().int().positive(),
  privateKey: SecretRef,
  installation: z.union([
    z.strictObject({
      owner: z.string().min(1),
    }),
    z.strictObject({
      id: z.number().int().positive(),
    }),
  ]),
  permissions: z.record(z.string(), z.string()).optional(),
});

const NamespaceConfig = z.strictObject({
  box: BoxConfig,
  defaultTtl: Ttl.default("P14D"),
  idleTimeout: IdleTimeout.default("PT15M"),
  labels: Labels.default({}),
  copilot: z
    .strictObject({
      githubApp: GithubAppConfig.optional(),
    })
    .optional(),
});

const WorkspacesConfig = z.strictObject({
  namespaces: z
    .record(NamespaceName, NamespaceConfig)
    .refine((namespaces) => Object.keys(namespaces).length > 0, "Declare at least one namespace"),
});

/**
 * Validates a parsed config file; throws an Error listing every problem.
 * `readSecret` resolves secret references (e.g. a GitHub App private key).
 */
export const parseConfig = (
  raw: unknown,
  readSecret: (ref: SecretRef) => string = () => {
    throw new Error("Secrets are not available");
  },
): NamespaceDef[] => {
  const parsed = WorkspacesConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid workspaces config:\n${z.prettifyError(parsed.error)}`);
  }
  return Object.entries(parsed.data.namespaces).map(([name, { copilot, ...ns }]) => {
    const app = copilot?.githubApp;
    if (!app) {
      return {
        name,
        ...ns,
      };
    }
    let privateKey: string;
    try {
      privateKey = readSecret(app.privateKey);
    } catch (e) {
      throw new Error(
        `Namespace '${name}': could not read copilot.githubApp.privateKey: ${(e as Error).message}`,
      );
    }
    const githubApp: GithubAppDef = {
      ...app,
      privateKey,
    };
    return {
      name,
      ...ns,
      copilot: {
        githubApp,
      },
    };
  });
};
