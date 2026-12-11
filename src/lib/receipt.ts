import { z } from "zod";
import { boardLabel } from "@/lib/board-label";

// A sent application's receipt (Phase D, D7 and D8; design/journey.html Sent and Applications): who sent it to whom,
// the role, the board's form, how many fields were filled and how many the user typed, the board's reference and the
// time. Built from what is already stored: Application.fields and the "submit" event's confirmation text. No schema.

export type ReceiptData = {
  from: string;
  to: string;
  role: string;
  form: string | null;
  fields: number;
  typed: number;
  reference: string;
  /** ISO time it was sent. */
  sentAt: string;
};

const fieldsSchema = z.array(z.object({ key: z.string(), source: z.string() }).passthrough());

type EventLike = { type: string; message: string; data?: unknown };

/** The keys the user answered for this application ("answer" events carry them, never the answers). */
function answeredKeys(events: EventLike[]): Set<string> {
  const keys = new Set<string>();
  for (const event of events) {
    if (event.type !== "answer") continue;
    const parsed = z.object({ keys: z.array(z.string()) }).safeParse(event.data);
    if (parsed.success) for (const key of parsed.data.keys) keys.add(key);
  }
  return keys;
}

/**
 * Fields filled, and the ones the user typed for this application: their own answers to a question the agent asked
 * while applying. Standing answers from onboarding were typed once, before; they count as filled, not as typed here.
 */
export function fieldCounts(fields: unknown, events: EventLike[]) {
  const parsed = fieldsSchema.safeParse(fields ?? []);
  const list = parsed.success ? parsed.data : [];
  const asked = answeredKeys(events);
  return { fields: list.length, typed: list.filter((field) => field.source === "user" && asked.has(field.key)).length };
}

/**
 * The board's own reference from the submit event ("Application submitted. Confirmation: …"): a number the page
 * showed next to "reference", "confirmation" or "#". Else ours, short: the end of the application id.
 */
export function parseReference(message: string | null | undefined, applicationId: string): string {
  const text = (message ?? "").replace(/^Application submitted\.\s*Confirmation:\s*/i, "");
  const labelled = text.match(/\b(?:reference|confirmation|application|submission|candidate)\s*(?:number|no\.?|id|code|#)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{3,23})\b/i);
  if (labelled && /\d/.test(labelled[1])) return labelled[1].toUpperCase();
  const hashed = text.match(/#\s?([A-Z0-9][A-Z0-9-]{3,23})\b/i);
  if (hashed && /\d/.test(hashed[1])) return hashed[1].toUpperCase();
  return `WM-${applicationId.slice(-6).toUpperCase()}`;
}

/** The receipt for a sent application. */
export function buildReceipt(input: {
  applicationId: string;
  from: string;
  company: string;
  role: string;
  source: string | null | undefined;
  fields: unknown;
  events: EventLike[];
  submittedAt: Date | null;
  updatedAt: Date;
}): ReceiptData {
  const submit = input.events.findLast((event) => event.type === "submit");
  const counts = fieldCounts(input.fields, input.events);
  return {
    from: input.from,
    to: input.company,
    role: input.role,
    // The practice form (/mock/greenhouse) has no board of its own.
    form: input.source === "mock" ? "Practice form" : boardLabel(input.source),
    fields: counts.fields,
    typed: counts.typed,
    reference: parseReference(submit?.message, input.applicationId),
    sentAt: (input.submittedAt ?? input.updatedAt).toISOString(),
  };
}

// One dry line about the form on the Sent screen, a different one each time (design/journey.html QUIPS). Each is
// true of any form: none claims a thing about this form that the agent did not see.
const LINES = [
  (n: number) => `Expectation: one-click apply.\nReality: ${n} fields. Done anyway.`,
  (n: number) => `${n} fields, every one of them filled. You were busy anyway.`,
  () => "Same name, same email, one more form. Filled again, so you didn't have to.",
  () => "Nobody:\nTheir form: please tell us about yourself, again. Done.",
  () => "Their form had questions. I had your answers.",
] as const;

/** The line for one application: picked by its id, so it stays the same on every look. */
export function formLine(applicationId: string, fields: number): string {
  let hash = 0;
  for (const char of applicationId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const usable = fields > 0 ? LINES : LINES.slice(2);
  return usable[hash % usable.length](fields);
}
