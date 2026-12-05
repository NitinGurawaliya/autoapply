import type { WhatsAppPace } from "@/modules/governance/rules";
import { readPlan, readState, type DayPlan } from "./state";
import type { SettingsWrite, Store } from "./store";

/**
 * Phase Y, Y3, Y5 and Y9 (docs/whatsapp/TDD.md 4.1 item 7, 4.6, 4.8, 4.15): the day's plan per user, drawn once a local day
 * into `WhatsAppLink.plan`: the morning at the user's `morningAt` in their `timezone` (Y3) and the day's drop counts. A drop
 * is a new job, sent when it comes in (Y9; nudge.ts); whether one may go now is `dropCheck` (quiet hours, the day's drops and
 * messages, the gap since the last outbound, ask mode, the back-off). Pure, with no clock of its own: the caller passes
 * `now`. A user who stopped (`optedOutAt`) or paused (`pausedUntil` in the future) has no plan.
 */

export const DEFAULT_ZONE = "Asia/Kolkata";
/** A morning missed by more than this (the worker was down) is not sent late: the day has moved on. */
export const MORNING_GRACE_MS = 3 * 3600_000;

export type PlanLink = { optedOutAt: Date | null; pausedUntil: Date | null; timezone: string; morningAt: string; dropsPerDay?: number };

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

const minutesOf = (hhmm: string) => {
  const [hour, minute] = hhmm.split(":").map(Number);
  return hour * 60 + minute;
};

/** Whether the clock in the user's zone at `at` is inside the quiet hours [start, end), which may run past midnight. */
export function inQuietHours(at: Date, timezone: string, quiet: [string, string]) {
  const wall = wallClock(at, zoneOf(timezone));
  const minute = wall.hour * 60 + wall.minute;
  const [start, end] = quiet.map(minutesOf);
  if (start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** The start of the user's day at `now`: the day's message cap counts from here. */
export const dayStart = (now: Date, timezone: string) => zonedInstant(localDay(now, timezone), "00:00", timezone);

/** The drops a user may get today: their own setting, never above the rule. */
export const dropLimit = (link: Pick<PlanLink, "dropsPerDay">, pace: WhatsAppPace) => Math.max(0, Math.min(link.dropsPerDay ?? 0, pace.dropsPerDay));

/**
 * Today's plan, or null for a user nothing is sent to. The morning is the user's own time, so it is deterministic. What
 * carries over from the last plan (Y9): the jobs already dropped and the last scan.
 */
export function drawPlan(link: PlanLink, now: Date, previous: DayPlan | null = null): DayPlan | null {
  if (!mayNudge(link, now)) return null;
  const zone = zoneOf(link.timezone);
  const day = localDay(now, zone);
  const time = isMorningTime(link.morningAt) ? link.morningAt : "08:30";
  const morning = zonedInstant(day, time, zone);
  return {
    day,
    morning: morning.toISOString(),
    sentMorning: false,
    sentDrops: 0,
    sentTemplates: 0,
    morningTries: 0,
    ...(previous?.sentJobs ? { sentJobs: previous.sentJobs } : {}),
    ...(previous?.scannedAt ? { scannedAt: previous.scannedAt } : {}),
  };
}

/**
 * The plan to keep for today: the stored one when it is today's, a fresh one otherwise (null for a user nothing is sent to).
 * `changed` says whether it must be saved.
 */
export function planFor(link: PlanLink & { plan: unknown }, now: Date): { plan: DayPlan | null; changed: boolean } {
  if (!mayNudge(link, now)) return { plan: null, changed: link.plan !== null && link.plan !== undefined };
  const stored = readPlan(link.plan);
  if (stored && stored.day === localDay(now, link.timezone)) return { plan: stored, changed: false };
  return { plan: drawPlan(link, now, stored), changed: true };
}

/** Whether the morning digest is due now (within its grace, not yet sent). */
export function due(plan: DayPlan | null, now: Date): "morning" | null {
  if (!plan) return null;
  const at = Date.parse(plan.morning);
  return !plan.sentMorning && now.getTime() >= at && now.getTime() < at + MORNING_GRACE_MS ? "morning" : null;
}

/** An ask (or a STOP waiting for its yes) older than this no longer holds a drop back. */
const ASK_FRESH_MS = 24 * 3600_000;

export type DropVerdict = { send: true } | { send: false; reason: "quiet_hours" | "drop_limit" | "message_cap" | "backoff" | "in_ask" | "gap" };

/**
 * Whether a drop may go out now (TDD 4.8, 4.15). Nothing is given up: a job held back stays new for a day and goes at the
 * first tick that allows it (the quiet hours hold it to the morning). Which job, and whether there is one, is the caller's.
 */
export function dropCheck(input: {
  plan: DayPlan;
  link: Pick<PlanLink, "timezone" | "dropsPerDay"> & { lastOutboundAt: Date | null; ignored: number; state: unknown };
  now: Date;
  pace: WhatsAppPace;
  /** Every outbound message to the user since the start of their day. */
  outboundToday: number;
}): DropVerdict {
  const { plan, link, now, pace } = input;
  if (inQuietHours(now, link.timezone, pace.quietHours)) return { send: false, reason: "quiet_hours" };
  if (plan.sentDrops >= dropLimit(link, pace)) return { send: false, reason: "drop_limit" };
  if (input.outboundToday >= pace.messagesPerDay) return { send: false, reason: "message_cap" };
  // The user has not answered the last drops: only the morning until they write (their message resets `ignored`).
  if (link.ignored >= pace.ignoredBeforeBackoff) return { send: false, reason: "backoff" };
  const state = readState(link.state);
  if (state && (state.mode === "ask" || state.mode === "confirm_stop") && now.getTime() - Date.parse(state.updatedAt) < ASK_FRESH_MS) return { send: false, reason: "in_ask" };
  if (link.lastOutboundAt && now.getTime() - link.lastOutboundAt.getTime() < pace.minGapMinutes * 60_000) return { send: false, reason: "gap" };
  return { send: true };
}

export type SettingsPatch = { morningAt?: string; timezone?: string; dropsPerDay?: number; pausedUntil?: string | null; stopped?: boolean };

/** The longest pause, in the settings and in the chat's "pause N days" (consent.ts). */
export const MAX_PAUSE_DAYS = 90;

/**
 * PATCH /api/whatsapp/settings: the time, the zone, the drops a day (0 to the rule) and the pause (an instant in the future
 * up to 90 days ahead, or null to resume), validated. A change of time or zone made before today's morning went out moves
 * today's morning (the day's drops and the jobs already dropped are kept); one made after leaves today alone. The drops a
 * day are read at every drop, so a change counts from now (those already sent count against the new number).
 */
export async function changeSettings(userId: string, patch: SettingsPatch, store: Store, pace?: WhatsAppPace, now = new Date()): Promise<"ok" | "no_link" | "invalid"> {
  const given = (["morningAt", "timezone", "dropsPerDay", "pausedUntil", "stopped"] as const).filter((key) => patch[key] !== undefined);
  if (given.length === 0) return "invalid";
  if (patch.morningAt !== undefined && !isMorningTime(patch.morningAt)) return "invalid";
  if (patch.timezone !== undefined && !isTimeZone(patch.timezone)) return "invalid";
  const maxDrops = pace?.dropsPerDay ?? 6;
  if (patch.dropsPerDay !== undefined && !(Number.isInteger(patch.dropsPerDay) && patch.dropsPerDay >= 0 && patch.dropsPerDay <= maxDrops)) return "invalid";
  let pausedUntil: Date | null | undefined;
  if (patch.pausedUntil !== undefined) {
    pausedUntil = patch.pausedUntil === null ? null : new Date(patch.pausedUntil);
    if (pausedUntil && (Number.isNaN(pausedUntil.getTime()) || pausedUntil.getTime() <= now.getTime() || pausedUntil.getTime() > now.getTime() + MAX_PAUSE_DAYS * 24 * 3600_000)) return "invalid";
  }
  const link = await store.findLinkByUser(userId);
  if (!link) return "no_link";
  const write: SettingsWrite = {
    ...(patch.morningAt !== undefined ? { morningAt: patch.morningAt } : {}),
    ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    ...(patch.dropsPerDay !== undefined ? { dropsPerDay: patch.dropsPerDay } : {}),
    ...(pausedUntil !== undefined ? { pausedUntil } : {}),
  };
  if (Object.keys(write).length > 0) await store.updateSettings(userId, write);
  // Y12: the card's Stop messages (no Unlink for a user who signs in with the number): optedOutAt, exactly as STOP.
  if (patch.stopped !== undefined) await store.updateConsent(userId, { optedOutAt: patch.stopped ? now : null });
  const plan = readPlan(link.plan);
  if (!plan) return "ok";
  if ((patch.morningAt !== undefined || patch.timezone !== undefined) && !plan.sentMorning) {
    const moved = drawPlan({ ...link, ...write, pausedUntil: null, optedOutAt: null }, now, plan);
    await store.savePlan(userId, moved && moved.day === plan.day ? { ...plan, morning: moved.morning } : moved);
  }
  return "ok";
}
