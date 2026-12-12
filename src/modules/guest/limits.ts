import { addressKey } from "@/modules/whatsapp/phone-code";
import { guestRules, type GuestLimits } from "@/modules/governance";
import { rateLimit } from "@/lib/rate-limit";

/**
 * D5a (docs/journey/TDD.md 4.8): checked before anything is stored or any model is called. Keyed by addressKey(ip), never
 * the address; a request with no address counts against one shared key, so it cannot slip past. `ns` is for tests only:
 * their keys never touch the real counters.
 */

type Allow = (key: string, max: number, windowSeconds: number) => Promise<{ ok: boolean; retryAfterSeconds: number }>;
type Deps = { allow?: Allow; rules?: GuestLimits; ns?: string };

export type UploadVerdict = { ok: true; addressKey: string | null } | { ok: false; error: "rate_limited"; retryAfterSeconds: number } | { ok: false; error: "guests_full"; retryAfterSeconds: number };

/**
 * The part of an address a limit counts (security review, 12 Dec): an IPv4 address whole, an IPv6 address by its /64,
 * the block one home or phone is given, so walking its 2^64 addresses is not 2^64 fresh limits. null for anything else.
 */
export function addressForLimits(ip: string | null): string | null {
  const text = ip?.trim().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  if (v4) return v4[1].split(".").every((part) => Number(part) <= 255) ? v4[1] : null;
  if (!/^[0-9a-f:]+$/i.test(text) || !text.includes(":")) return null;
  const halves = text.toLowerCase().split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Under Vercel's 4.5 MB request body cap, so a too-big file gets our answer, not the platform's 413 (review 6). */
export const GUEST_UPLOAD_MAX_BYTES = 4_000_000;
/** The multipart wrapper around the file: boundaries, headers, the name. */
const FORM_OVERHEAD = 64_000;

/** The declared Content-Length, checked before the body is read: missing, zero, malformed or too big is refused. */
export function uploadLengthOk(contentLength: string | null) {
  const declared = Number(contentLength ?? "");
  return Number.isInteger(declared) && declared > 0 && declared <= GUEST_UPLOAD_MAX_BYTES + FORM_OVERHEAD;
}

export function guestAddressKey(ip: string | null) {
  const counted = addressForLimits(ip);
  return counted ? addressKey(counted) : null;
}

export async function allowGuestUpload(input: { ip: string | null; guestUserId: string | null }, deps: Deps = {}): Promise<UploadVerdict> {
  const allow = deps.allow ?? rateLimit;
  const rules = deps.rules ?? guestRules();
  const ns = deps.ns ?? "";
  const key = guestAddressKey(input.ip);
  const address = key ?? "none";
  const checks: Array<[string, number, number]> = [
    [`${ns}guest-up-ip:${address}`, rules.perAddressPerHour, 3600],
    [`${ns}guest-up-ip-d:${address}`, rules.perAddressPerDay, 86_400],
    ...(input.guestUserId ? [[`${ns}guest-up:${input.guestUserId}`, rules.perGuest, 86_400] as [string, number, number]] : []),
  ];
  for (const [limitKey, max, seconds] of checks) {
    const allowed = await allow(limitKey, max, seconds);
    if (!allowed.ok) return { ok: false, error: "rate_limited", retryAfterSeconds: allowed.retryAfterSeconds };
  }
  // The total last: a refusal above never uses up one of the day's uploads.
  const total = await allow(`${ns}guest-up-all`, rules.perDay, 86_400);
  if (!total.ok) return { ok: false, error: "guests_full", retryAfterSeconds: total.retryAfterSeconds };
  return { ok: true, addressKey: key };
}

/**
 * Re-review 2 (12 Dec): a guest's reads, per guest and per address (by its /64). The matches page polls every 2 s for up
 * to 20 s, then asks once for the fallback, which ranks the open jobs (`rankedFeed`), so that one is the tightest.
 * Requests with no guest (a Start over after the day) count against the address only. Per hour.
 */
export const GUEST_READ_LIMITS = {
  matches: { perGuest: 180, perAddress: 600 },
  fallback: { perGuest: 6, perAddress: 30 },
  profile: { perGuest: 60, perAddress: 300 },
  delete: { perGuest: 10, perAddress: 30 },
  // The guest feed (12 Dec): its skips, and the posting beside the card from 1024 px.
  swipe: { perGuest: 300, perAddress: 1000 },
  about: { perGuest: 300, perAddress: 1000 },
} as const;

export type GuestRead = keyof typeof GUEST_READ_LIMITS;

export async function allowGuestRead(kind: GuestRead, input: { guestUserId: string | null; ip: string | null }, deps: Deps = {}) {
  const allow = deps.allow ?? rateLimit;
  const ns = deps.ns ?? "";
  const limits = GUEST_READ_LIMITS[kind];
  const checks: Array<[string, number]> = [
    ...(input.guestUserId ? [[`${ns}guest-${kind}:${input.guestUserId}`, limits.perGuest] as [string, number]] : []),
    [`${ns}guest-${kind}-ip:${guestAddressKey(input.ip) ?? "none"}`, limits.perAddress],
  ];
  for (const [key, max] of checks) {
    const allowed = await allow(key, max, 3600);
    if (!allowed.ok) return allowed;
  }
  return { ok: true as const, retryAfterSeconds: 0 };
}

/** The Fix form and the two answers: a guest's saves an hour. */
export async function allowGuestSave(guestUserId: string, deps: Deps = {}) {
  const allow = deps.allow ?? rateLimit;
  const rules = deps.rules ?? guestRules();
  return allow(`${deps.ns ?? ""}guest-fix:${guestUserId}`, rules.savesPerHour, 3600);
}

/** The upload that made the guest counts as its first of `perGuest`. */
export async function countFirstUpload(guestUserId: string, deps: Deps = {}) {
  const allow = deps.allow ?? rateLimit;
  const rules = deps.rules ?? guestRules();
  await allow(`${deps.ns ?? ""}guest-up:${guestUserId}`, rules.perGuest, 86_400);
}
