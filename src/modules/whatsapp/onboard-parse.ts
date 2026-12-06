import { classifyTitle, TRACK_LABELS, TRACKS, type Track } from "@/modules/jobs/functions";

/**
 * Y14 (docs/whatsapp-onboarding/TDD.md 4.4, 5): the onboarding's typed answers read with rules, never the model. Each
 * function returns null when the text does not read, and the conversation restates its question. Nothing here logs.
 */

const LAKH = 100_000;

/** A yearly CTC in lakhs: "12 LPA", "12.5 lakh", "850000", "8,50,000", "1.2 cr", "85k a month". Null when it doesn't read. */
export function parseCtc(input: string | null | undefined): number | null {
  const text = (input ?? "").toLowerCase().replace(/₹|\brs\.?|\binr\b/g, " ").trim();
  if (!text || /[$€£]|usd|eur|gbp/.test(text)) return null;
  const match = /(\d[\d,]*(?:\.\d+)?)\s*(lpa|lakhs?|lacs?|l\b|cr(?:ores?)?\b|k\b|thousand)?/.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  const unit = match[2] ?? "";
  const monthly = /month|p\.?\s?m\b|\/\s?m\b|pm\b/.test(text);
  let lakhs: number;
  if (unit.startsWith("cr")) lakhs = value * 100;
  else if (unit === "k" || unit === "thousand") lakhs = (value * 1000) / LAKH;
  else if (unit) lakhs = value;
  else if (value <= 200) lakhs = value;
  else if (value >= 10_000) lakhs = value / LAKH;
  else return null;
  if (monthly && unit !== "lpa") lakhs *= 12;
  if (lakhs < 0 || lakhs > 2000) return null;
  return Math.round(lakhs * 100) / 100;
}

/**
 * Both CTCs typed in one message (6 Dec): "12, 15", "12 lpa and 15 lpa", "8.5 to 11", "1200000 / 1500000". Two that read
 * give [current, expected]; otherwise the whole text as one CTC, [current, null]; null when nothing reads. A comma splits
 * only with a space after it, so "12,00,000" stays one number.
 */
export function parseCtcPair(input: string | null | undefined): [number, number | null] | null {
  const text = (input ?? "").trim();
  const parts = text.split(/\s*(?:,\s+|;|\/|\bto\b|\band\b|->|→|–|\s-\s)\s*/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 2) {
    const current = parseCtc(parts[0]);
    const expected = parseCtc(parts[1]);
    if (current !== null && expected !== null) return [current, expected];
  }
  const one = parseCtc(text);
  return one === null ? null : [one, null];
}

/** "12 LPA", "12.5 LPA"; 0 as "0" (a fresher). One decimal at most. */
export function formatLpa(lakhs: number) {
  if (lakhs <= 0) return "0";
  const rounded = Math.round(lakhs * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} LPA`;
}

/** A notice period in days: "immediately", "30", "30 days", "2 months", "3 weeks". Null when it doesn't read. */
export function parseNoticeDays(input: string | null | undefined): number | null {
  const text = (input ?? "").toLowerCase().trim();
  if (/^(immediate(ly)?|now|right away|asap|0|zero|none|no notice)\b/.test(text)) return 0;
  const match = /(\d{1,3})\s*(days?|d\b|weeks?|w\b|months?|m\b)?/.exec(text);
  if (!match) return null;
  const count = Number(match[1]);
  const unit = match[2] ?? "days";
  const days = unit.startsWith("w") ? count * 7 : unit.startsWith("m") ? count * 30 : count;
  return days >= 0 && days <= 365 ? days : null;
}

/** A plain email address, or null. */
export function parseEmail(input: string | null | undefined): string | null {
  const text = (input ?? "").trim().replace(/[.,;]+$/, "");
  if (text.length > 254 || !/^[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}$/i.test(text)) return null;
  return text;
}

/** "r•••@gmail.com": the first letter and the domain. */
export function maskEmail(email: string) {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 1)}•••@${domain ?? ""}`;
}

/** Countries typed for citizenship: letters, spaces, commas, at most 200 characters; tidied to "India, Canada". */
export function parseCountries(input: string | null | undefined): string | null {
  const parts = (input ?? "")
    .split(/,|\band\b|&|\//i)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.some((part) => !/^[\p{L} .'-]{2,60}$/u.test(part))) return null;
  const tidy = parts.map((part) => part.replace(/(^|\s)\p{Ll}/gu, (letter) => letter.toUpperCase()));
  const joined = [...new Set(tidy)].join(", ");
  return joined.length <= 200 ? joined : null;
}

/** Where to work, as the web's preferred_location answer: "India", "India,US" or "India,US,Other". */
export function matchLocation(input: string | null | undefined): string | null {
  const text = (input ?? "").toLowerCase();
  if (/anywhere|any where|everywhere|worldwide|global|remote/.test(text)) return "India,US,Other";
  const india = /india/.test(text);
  const us = /\bus\b|\busa\b|united states|america/.test(text);
  if (india && us) return "India,US";
  if (india) return "India";
  return null;
}

/** List row titles fit 24 characters; the one track label that doesn't gets a shorter name here. */
export const TRACK_ROW: Record<Track, string> = { ...TRACK_LABELS, solutions: "Solutions engineering" };

const GENERIC = new Set(["engineering", "engineer", "management", "and", "test"]);

/** A kind of role typed in the chat ("data engineering", "react developer"), as a track; null when none fits. */
export function matchTrack(input: string | null | undefined): Track | null {
  const text = (input ?? "").trim().toLowerCase();
  if (text.length < 2 || text.length > 80) return null;
  const fold = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const folded = fold(text);
  for (const track of TRACKS) {
    const label = fold(TRACK_LABELS[track]);
    if (folded === label || folded === fold(TRACK_ROW[track]) || folded === track.replace(/_/g, " ")) return track;
  }
  for (const track of TRACKS) {
    const words = fold(TRACK_LABELS[track]).split(" ").filter((word) => word.length > 2 && !GENERIC.has(word));
    if (words.some((word) => folded.split(" ").includes(word))) return track;
  }
  const classified = classifyTitle(text).track;
  return classified ?? null;
}
