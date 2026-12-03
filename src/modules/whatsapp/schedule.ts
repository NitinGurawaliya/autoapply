import type { WhatsAppPace } from "@/modules/governance/rules";
import { readPlan, readState, type DayPlan } from "./state";
import type { SettingsWrite, Store } from "./store";

/**
 * Phase Y, Y3 and Y5 (docs/whatsapp/TDD.md 4.1 item 7, 4.6, 4.8): the day's plan per user, drawn once a local day into
 * `WhatsAppLink.plan`: the morning at the user's `morningAt` in their `timezone` (Y3), and the drops (Y5): as many random
 * times as the user's `dropsPerDay` (bounded by the `whatsapp_drops_per_day` rule) outside the quiet hours, at least
 * `whatsapp_min_gap_minutes` apart and from the morning, none before the plan was drawn. Whether a due drop goes out is
 * `dropCheck` (quiet hours, the day's message cap, the gap since the last outbound, ask mode, the back-off). Pure, with no
 * clock or dice of its own: the caller passes `now` and `random`. A user who stopped (`optedOutAt`) or paused
 * (`pausedUntil` in the future) has no plan.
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
const hhmmOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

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

/** A drop is drawn at least this long before the quiet hours begin, so the 5-minute nudge still finds the hours open. */
const QUIET_MARGIN_MIN = 10;

/** The day's open stretches (outside the quiet hours) as instants, [from, to). */
function openStretches(day: string, timezone: string, quiet: [string, string]): Array<[number, number]> {
  const [start, end] = quiet.map(minutesOf);
  const at = (minute: number) => (minute >= 24 * 60 ? zonedInstant(day, "23:59", timezone).getTime() + 60_000 : zonedInstant(day, hhmmOf(minute), timezone).getTime());
  const minutes: Array<[number, number]> = start === end ? [[0, 24 * 60]] : start < end ? [[0, start], [end, 24 * 60]] : [[end, start]];
  return minutes.map(([from, to]) => [at(from), at(Math.max(from, to - QUIET_MARGIN_MIN))] as [number, number]).filter(([from, to]) => to > from);
}

/**
 * `count` random drop times on `day`, outside the quiet hours, not before `earliest`, at least the gap apart and from the
 * morning, whole minutes, in order. When `count` will not fit after many draws, one fewer is tried: a short day gets fewer drops.
 */
export function drawDrops(input: { day: string; timezone: string; count: number; earliest: Date; morning: Date | null; pace: WhatsAppPace; random: () => number }): string[] {
  const gap = input.pace.minGapMinutes * 60_000;
  const earliest = Math.ceil(input.earliest.getTime() / 60_000) * 60_000;
  const stretches = openStretches(input.day, zoneOf(input.timezone), input.pace.quietHours)
    .map(([from, to]) => [Math.max(from, earliest), to] as [number, number])
    .filter(([from, to]) => to > from);
  const length = stretches.reduce((sum, [from, to]) => sum + (to - from), 0);
  if (length <= 0) return [];
  /** A uniform point of the open stretches, to the minute. */
  const point = () => {
    let offset = Math.min(input.random(), 0.999999) * length;
    for (const [from, to] of stretches) {
      if (offset < to - from) return Math.floor((from + offset) / 60_000) * 60_000;
      offset -= to - from;
    }
    return stretches[stretches.length - 1][0];
  };
  const morning = input.morning?.getTime() ?? null;
  for (let count = Math.max(0, input.count); count > 0; count -= 1) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const times = Array.from({ length: count }, point).sort((a, b) => a - b);
      const apart = times.every((time, index) => index === 0 || time - times[index - 1] >= gap);
      const clearOfMorning = morning === null || times.every((time) => Math.abs(time - morning) >= gap);
      if (apart && clearOfMorning) return times.map((time) => new Date(time).toISOString());
    }
  }
  return [];
}

/** The drops a user may get today: their own setting, never above the rule. */
export const dropLimit = (link: Pick<PlanLink, "dropsPerDay">, pace: WhatsAppPace) => Math.max(0, Math.min(link.dropsPerDay ?? 0, pace.dropsPerDay));

/**
 * Today's plan, or null for a user nothing is sent to. The morning is the user's own time, so it is deterministic; the drops
 * (with `pace`; Y3's callers pass none and get none) are random times from `now` on.
 */
export function drawPlan(link: PlanLink, now: Date, pace?: WhatsAppPace, random: () => number = Math.random): DayPlan | null {
  if (!mayNudge(link, now)) return null;
  const zone = zoneOf(link.timezone);
  const day = localDay(now, zone);
  const time = isMorningTime(link.morningAt) ? link.morningAt : "08:30";
  const morning = zonedInstant(day, time, zone);
  const drops = pace ? drawDrops({ day, timezone: zone, count: dropLimit(link, pace), earliest: now, morning, pace, random }) : [];
  return { day, morning: morning.toISOString(), drops, sentMorning: false, sentDrops: 0, nextDrop: 0, morningTries: 0 };
}

/**
 * The plan to keep for today: the stored one when it is today's, a fresh one otherwise (null for a user nothing is sent to).
 * `changed` says whether it must be saved.
 */
export function planFor(link: PlanLink & { plan: unknown }, now: Date, pace?: WhatsAppPace, random?: () => number): { plan: DayPlan | null; changed: boolean } {
  if (!mayNudge(link, now)) return { plan: null, changed: link.plan !== null && link.plan !== undefined };
  const stored = readPlan(link.plan);
  if (stored && stored.day === localDay(now, link.timezone)) return { plan: stored, changed: false };
  return { plan: drawPlan(link, now, pace, random), changed: true };
}

/** What is due in the plan now: the morning (within its grace), else the next drop whose time has come. */
export function due(plan: DayPlan | null, now: Date): "morning" | "drop" | null {
  if (!plan) return null;
  const at = Date.parse(plan.morning);
  if (!plan.sentMorning && now.getTime() >= at && now.getTime() < at + MORNING_GRACE_MS) return "morning";
  const next = plan.drops[plan.nextDrop ?? 0];
  return next && now.getTime() >= Date.parse(next) ? "drop" : null;
}

/** An ask (or a STOP waiting for its yes) older than this no longer holds a drop back. */
const ASK_FRESH_MS = 24 * 3600_000;

export type DropVerdict = { send: true } | { send: false; reason: "passed" | "quiet_hours" | "drop_limit" | "message_cap" | "backoff" | "in_ask" | "gap"; final: boolean };

/**
 * Whether the due drop goes out now (TDD 4.6 item 3, 4.8). `final` says the drop is given up for today; otherwise it waits
 * for a later tick, until its time has passed (the next drop's time, or the quiet hours). The unswiped job is the caller's
 * last check (it reads the database).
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
  const following = plan.drops[(plan.nextDrop ?? 0) + 1];
  if (following && now.getTime() >= Date.parse(following)) return { send: false, reason: "passed", final: true };
  if (inQuietHours(now, link.timezone, pace.quietHours)) return { send: false, reason: "quiet_hours", final: true };
  if (plan.sentDrops >= dropLimit(link, pace)) return { send: false, reason: "drop_limit", final: true };
  if (input.outboundToday >= pace.messagesPerDay) return { send: false, reason: "message_cap", final: true };
  // The user has not answered the last drops: only the morning until they write (their message resets `ignored`).
  if (link.ignored >= pace.ignoredBeforeBackoff) return { send: false, reason: "backoff", final: false };
  const state = readState(link.state);
  if (state && (state.mode === "ask" || state.mode === "confirm_stop") && now.getTime() - Date.parse(state.updatedAt) < ASK_FRESH_MS) return { send: false, reason: "in_ask", final: false };
  if (link.lastOutboundAt && now.getTime() - link.lastOutboundAt.getTime() < pace.minGapMinutes * 60_000) return { send: false, reason: "gap", final: false };
  return { send: true };
}

export type SettingsPatch = { morningAt?: string; timezone?: string; dropsPerDay?: number; pausedUntil?: string | null };

/** The longest pause, in the settings and in the chat's "pause N days" (consent.ts). */
export const MAX_PAUSE_DAYS = 90;

/**
 * PATCH /api/whatsapp/settings: the time, the zone, the drops a day (0 to the rule) and the pause (an instant in the future
 * up to 90 days ahead, or null to resume), validated. A change of time or zone made before today's morning went out redraws
 * today's plan (it is dropped here and drawn again by the next nudge); one made after leaves today alone. A change of the
 * drops a day redraws today's remaining drops from now (those already sent count against the new number).
 */
export async function changeSettings(userId: string, patch: SettingsPatch, store: Store, pace?: WhatsAppPace, now = new Date(), random: () => number = Math.random): Promise<"ok" | "no_link" | "invalid"> {
  const given = (["morningAt", "timezone", "dropsPerDay", "pausedUntil"] as const).filter((key) => patch[key] !== undefined);
  if (given.length === 0) return "invalid";
  if (patch.morningAt !== undefined && !isMorningTime(patch.morningAt)) return "invalid";
  if (patch.timezone !== undefined && !isTimeZone(patch.timezone)) return "invalid";
  const maxDrops = pace?.dropsPerDay ?? 3;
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
  await store.updateSettings(userId, write);
  const plan = readPlan(link.plan);
  if (!plan) return "ok";
  if ((patch.morningAt !== undefined || patch.timezone !== undefined) && !plan.sentMorning) {
    await store.savePlan(userId, null);
  } else if (patch.dropsPerDay !== undefined && pace && plan.day === localDay(now, link.timezone)) {
    const count = Math.max(0, dropLimit({ dropsPerDay: patch.dropsPerDay }, pace) - plan.sentDrops);
    const drops = drawDrops({ day: plan.day, timezone: link.timezone, count, earliest: now, morning: plan.sentMorning ? null : new Date(plan.morning), pace, random });
    await store.savePlan(userId, { ...plan, drops, nextDrop: 0 });
  }
  return "ok";
}
