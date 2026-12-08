import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";

/** First executable `gh` on `path`, skipping `exclude` (the shim dir). */
const findGh = (path: string, exclude?: string): string | undefined => {
  for (const entry of path.split(delimiter)) {
    if (!entry || !isAbsolute(entry) || (exclude && resolve(entry) === resolve(exclude))) {
      continue;
    }
    const candidate = join(entry, "gh");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return undefined;
};

/** Env vars that would otherwise override the token files; stripped in GitHub App mode. */
const TOKEN_ENV_VARS = [
  "COPILOT_GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
] as const;

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Lays out a per-message credentials dir (0700): the token (0600), an askpass
 * script, a git credential helper and a `gh` shim, all reading the token file
 * at use time so refreshes apply without restarting the agent. The shim is
 * only written (and its dir put on PATH) when a real `gh` is on PATH.
 * Returns the env to start the agent with (`undefined` = unset).
 */
export const writeCredentials = (
  dir: string,
  token: string,
  path = process.env.PATH ?? "",
): Record<string, string | undefined> => {
  mkdirSync(dir, {
    recursive: true,
    mode: 0o700,
  });
  chmodSync(dir, 0o700);
  const tokenFile = join(dir, "token");
  writeFileSync(tokenFile, token, {
    mode: 0o600,
  });
  const askpass = join(dir, "askpass");
  writeFileSync(askpass, `#!/bin/sh\nexec cat -- ${quote(tokenFile)}\n`, {
    mode: 0o700,
  });
  const bin = join(dir, "bin");
  const gh = findGh(path, bin);
  if (gh) {
    mkdirSync(bin, {
      mode: 0o700,
    });
    // Runs the real gh with GH_TOKEN read from the file.
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\nGH_TOKEN=$(cat -- ${quote(tokenFile)}) || exit 1\nexport GH_TOKEN\nexec ${quote(gh)} "$@"\n`,
      {
        mode: 0o700,
      },
    );
  }
  const helper = `!f() { test "$1" = get || exit 0; echo username=x-access-token; printf 'password=%s\\n' "$(cat -- ${quote(tokenFile)})"; }; f`;
  return {
    GITHUB_ASKPASS: askpass,
    // Undocumented in Copilot CLI: it runs this to get its GitHub token.
    CAPI_OAUTH_TOKEN_ASKPASS: askpass,
    ...(gh
      ? {
          PATH: path ? `${bin}${delimiter}${path}` : bin,
        }
      : {}),
    // An empty helper first clears inherited helpers.
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: helper,
    ...Object.fromEntries(
      TOKEN_ENV_VARS.map((name) => [
        name,
        undefined,
      ]),
    ),
  };
};

/** Atomically replaces the token, unless the dir is already gone (message ended). */
export const refreshToken = (dir: string, token: string): boolean => {
  if (!existsSync(dir)) {
    return false;
  }
  const tmp = join(dir, `token.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, token, {
      mode: 0o600,
    });
    renameSync(tmp, join(dir, "token"));
    return true;
  } catch {
    rmSync(tmp, {
      force: true,
    });
    return false;
  }
};
