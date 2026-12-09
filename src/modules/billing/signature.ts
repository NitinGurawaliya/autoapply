import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Phase B (docs/payments/TDD.md 4.1, 4.4): Dodo Payments signs webhooks the Standard Webhooks way. The signed content is
 * `${webhook-id}.${webhook-timestamp}.${raw body}`, HMAC-SHA256 with the base64 key after `whsec_`; the header holds one
 * or more space-separated `v1,<base64>` signatures. A timestamp more than 5 minutes from now either way is refused, so a
 * captured request cannot be replayed later. `secrets` may hold two keys, comma-separated, while one is being rotated.
 */

export const TOLERANCE_SECONDS = 5 * 60;

export type WebhookHeaders = { id: string | null; timestamp: string | null; signature: string | null };

export type Verdict = { ok: true } | { ok: false; reason: "missing_headers" | "no_secret" | "bad_timestamp" | "stale" | "bad_signature" };

function keyOf(secret: string) {
  const raw = secret.trim().replace(/^whsec_/, "");
  return Buffer.from(raw, "base64");
}

export function sign(secret: string, id: string, timestamp: string, body: string) {
  return createHmac("sha256", keyOf(secret)).update(`${id}.${timestamp}.${body}`).digest("base64");
}

function same(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function verifyWebhook(body: string, headers: WebhookHeaders, secrets: string | undefined, now = Date.now()): Verdict {
  const keys = (secrets ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (keys.length === 0) return { ok: false, reason: "no_secret" };
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing_headers" };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: "bad_timestamp" };
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return { ok: false, reason: "stale" };
  const offered = signature.split(" ").map((part) => part.trim()).filter((part) => part.startsWith("v1,")).map((part) => part.slice(3));
  for (const key of keys) {
    const expected = sign(key, id, timestamp, body);
    if (offered.some((candidate) => same(candidate, expected))) return { ok: true };
  }
  return { ok: false, reason: "bad_signature" };
}
