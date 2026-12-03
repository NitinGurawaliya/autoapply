import { readPlan, type DayPlan } from "./state";
import type { Store } from "./store";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.1 item 7, 4.6): the day's plan per user. Y3 plans the morning only: the user's
 * `morningAt` in their `timezone`, drawn once a day into `WhatsAppLink.plan` (`drops` stays empty until Y5). Pure, with no
 * clock of its own: the caller passes `now`. A user who stopped (`optedOutAt`) or paused (`pausedUntil` in the future) has no plan.
 */

export const DEFAULT_ZONE = "Asia/Kolkata";
/** A morning missed by more than this (the worker was down) is not sent late: the day has moved on. */
export const MORNING_GRACE_MS = 3 * 3600_000;

export type PlanLink = { optedOutAt: Date | null; pausedUntil: Date | null; timezone: string; morningAt: string };

export const isMorningTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export function isTimeZone(value: string) {
  if (!value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A stored zone that is no longer valid reads as the default rather than breaking the user's day. */
const zoneOf = (timezone: string) => (isTimeZone(timezone) ? timezone : DEFAULT_ZONE);

function wallClock(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** The zone's offset from UTC at an instant, in minutes. */
function offsetMinutes(at: Date, timeZone: string) {
  const wall = wallClock(at, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The user's calendar day at `now`, "2026-12-03". */
export function localDay(now: Date, timezone: string) {
  const wall = wallClock(now, zoneOf(timezone));
  return `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

/** The instant at which the clock in `timezone` reads `hhmm` on `day` ("2026-12-03"). Twice around, so a day with a clock change is right. */
export function zonedInstant(day: string, hhmm: string, timezone: string) {
  const timeZone = zoneOf(timezone);
  const [year, month, date] = day.split("-").map(Number);
  const [hour, minute] = hhmm.split(":").map(Number);
  const wall = Date.UTC(year, month - 1, date, hour, minute);
  let guess = wall - offsetMinutes(new Date(wall), timeZone) * 60_000;
  guess = wall - offsetMinutes(new Date(guess), timeZone) * 60_000;
  return new Date(guess);
}

/** Whether anything may be sent on its own to this user now. */
export const mayNudge = (link: Pick<PlanLink, "optedOutAt" | "pausedUntil">, now: Date) =>
  link.optedOutAt === null && !(link.pausedUntil && link.pausedUntil.getTime() > now.getTime());

/** Today's plan, or null for a user nothing is sent to. The morning is the user's own time, so drawing it is deterministic. */
export function drawPlan(link: PlanLink, now: Date): DayPlan | null {
  if (!mayNudge(link, now)) return null;
  const zone = zoneOf(link.timezone);
  const day = localDay(now, zone);
  const time = isMorningTime(link.morningAt) ? link.morningAt : "08:30";
  return { day, morning: zonedInstant(day, time, zone).toISOString(), drops: [], sentMorning: false, sentDrops: 0, morningTries: 0 };
}

/**
 * The plan to keep for today: the stored one when it is today's, a fresh one otherwise (null for a user nothing is sent to).
 * `changed` says whether it must be saved.
 */
export function planFor(link: PlanLink & { plan: unknown }, now: Date): { plan: DayPlan | null; changed: boolean } {
  if (!mayNudge(link, now)) return { plan: null, changed: link.plan !== null && link.plan !== undefined };
  const stored = readPlan(link.plan);
  if (stored && stored.day === localDay(now, link.timezone)) return { plan: stored, changed: false };
  return { plan: drawPlan(link, now), changed: true };
}

/** What is due in the plan now. Y5 adds the drops. */
export function due(plan: DayPlan | null, now: Date): "morning" | null {
  if (!plan || plan.sentMorning) return null;
  const at = Date.parse(plan.morning);
  return now.getTime() >= at && now.getTime() < at + MORNING_GRACE_MS ? "morning" : null;
}

export type SettingsPatch = { morningAt?: string; timezone?: string };

/**
 * PATCH /api/whatsapp/settings: the time and the zone, validated. A change made before today's morning went out redraws
 * today's plan (it is dropped here and drawn again by the next nudge); one made after leaves today alone.
 */
export async function changeSettings(userId: string, patch: SettingsPatch, store: Store): Promise<"ok" | "no_link" | "invalid"> {
  if ((patch.morningAt === undefined && patch.timezone === undefined) || (patch.morningAt !== undefined && !isMorningTime(patch.morningAt)) || (patch.timezone !== undefined && !isTimeZone(patch.timezone))) return "invalid";
  const link = await store.findLinkByUser(userId);
  if (!link) return "no_link";
  await store.updateSettings(userId, patch);
  const plan = readPlan(link.plan);
  if (plan && !plan.sentMorning) await store.savePlan(userId, null);
  return "ok";
}
