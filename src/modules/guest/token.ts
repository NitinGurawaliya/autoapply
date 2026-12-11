import { createHash, randomBytes } from "node:crypto";

/** D5a (docs/journey/TDD.md 4.9): the guest cookie's value, 32 random bytes, and the only thing stored of it, its sha256. */
export function newGuestToken() {
  return randomBytes(32).toString("base64url");
}

export function guestTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/** How a log line names a guest (TDD 4.9): the last 6 characters of the id, never more. */
export function guestTag(userId: string) {
  return `guest ...${userId.slice(-6)}`;
}
