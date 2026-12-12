import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { claimIntentFor, currentGuest, guestOnboardingEnabled, sameOrigin } from "@/lib/guest";
import { getAll, upsert } from "@/modules/answers";
import { CITIZENSHIP_KEY, CITIZENSHIP_QUESTION } from "@/modules/apply/abroad";
import { ACKNOWLEDGEMENT_KEY, ACKNOWLEDGEMENT_QUESTION } from "@/modules/apply/acknowledgement";
import { allowGuestSave } from "@/modules/guest";

// D5a (docs/journey/TDD.md 4.6 step 1, 6): the sign-in sheet's two answers, notice period and expected pay, as the user's
// own; the defaults today's confirm screen fills, only where the guest has none; and `accept_acknowledgements` = Yes (owner
// decision 8, TDD 11; the sheet says so above its Continue): required privacy notices, "my answers are true" and arbitration acknowledgements only. Marketing
// opt-ins and certifications of facts stay never auto-ticked (modules/apply/acknowledgement.ts).
export const runtime = "nodejs";

const body = z.object({
  notice_period: z.enum(["0", "15", "30", "60", "90"]),
  expected_ctc: z.string().trim().regex(/^\d{1,4}(\.\d{1,2})?$/),
});

export async function PUT(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const guest = await currentGuest();
  if (!guest) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  const limit = await allowGuestSave(guest.userId);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 422 });

  const profile = await db.profile.findUnique({ where: { userId: guest.userId }, select: { yearsExperience: true, country: true } });
  if (!profile) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  await upsert(guest.userId, { key: "notice_period", question: "Notice period", answer: parsed.data.notice_period, source: "user" });
  await upsert(guest.userId, { key: "expected_ctc", question: "Expected CTC", answer: parsed.data.expected_ctc, source: "user" });
  await upsert(guest.userId, { key: ACKNOWLEDGEMENT_KEY, question: ACKNOWLEDGEMENT_QUESTION, answer: "Yes", source: "user" });

  const saved = new Set((await getAll(guest.userId)).filter((answer) => answer.answer.trim()).map((answer) => answer.key));
  // Only a resume that says under a year is a fresher; unknown years never get a current pay of 0 (12 Dec).
  const fresher = profile.yearsExperience != null && profile.yearsExperience < 1;
  const country = profile.country?.trim() || "India";
  const defaults = [
    ...(fresher ? [{ key: "current_ctc", question: "Current CTC", answer: "0" }] : []),
    { key: "employment_type", question: "Employment type", answer: "Full-time" },
    { key: "preferred_location", question: "Preferred location", answer: /^india$/i.test(country) ? "India" : "Other" },
    { key: CITIZENSHIP_KEY, question: CITIZENSHIP_QUESTION, answer: country.slice(0, 200) },
  ];
  for (const row of defaults) {
    if (!saved.has(row.key)) await upsert(guest.userId, { ...row, source: "default" });
  }
  // The sheet sends this with the WhatsApp code: only that sign-in claims the guest (lib/guest.ts claimIntentOk).
  return NextResponse.json({ ok: true, claim: claimIntentFor(guest) });
}
