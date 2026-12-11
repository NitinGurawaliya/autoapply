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

export function guestAddressKey(ip: string | null) {
  return ip ? addressKey(ip) : null;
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
