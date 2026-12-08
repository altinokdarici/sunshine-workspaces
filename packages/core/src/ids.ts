import { randomBytes } from "node:crypto";

let seq = 0;
/** Sortable id: creation time, a per-process counter, then random bits. */
export const newId = (at: Date) =>
  `${at.getTime().toString().padStart(15, "0")}-${(seq++ % 1e6).toString().padStart(6, "0")}-${randomBytes(4).toString("hex")}`;
