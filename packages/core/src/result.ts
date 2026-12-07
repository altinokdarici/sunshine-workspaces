export type CoreError = {
  kind: "Conflict" | "NotFound" | "Unauthorized" | "Unavailable";
  message: string;
};

export type Result<T> =
  | {
      ok: true;
      value: T;
    }
  | {
      ok: false;
      error: CoreError;
    };

export const ok = <T>(value: T): Result<T> => ({
  ok: true,
  value,
});

export const err = (kind: CoreError["kind"], message: string): Result<never> => ({
  ok: false,
  error: {
    kind,
    message,
  },
});
