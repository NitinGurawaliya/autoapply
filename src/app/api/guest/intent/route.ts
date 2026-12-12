import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { claimIntentFor, currentGuest, guestOnboardingEnabled, sameOrigin } from "@/lib/guest";
import { getAll, upsert } from "@/modules/answers";
import { CITIZENSHIP_KEY, CITIZENSHIP_QUESTION } from "@/modules/apply/abroad";
import { ACKNOWLEDGEMENT_KEY, ACKNOWLEDGEMENT_QUESTION } from "@/modules/apply/acknowledgement";
import { allowGuestSave } from "@/modules/guest";

// D5 guest feed (docs/journey/TDD.md 4.6 step 1, 6): the sign-in sheet's Send code. The claim intent for the code that
// follows, `accept_acknowledgements` = Yes (the sheet's visible line says so above Send code; owner 12 Dec, ARCHITECTURE
// 6.18): required privacy notices, "my answers are true" and arbitration acknowledgements only; marketing opt-ins and
// certifications of facts stay never auto-ticked (modules/apply/acknowledgement.ts). And the defaults today's confirm
// screen fills, only where the guest has none. Notice and pay are asked after the sign-in ("Two things, once").
export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const guest = await currentGuest();
  if (!guest) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  const limit = await allowGuestSave(guest.userId);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });

  const profile = await db.profile.findUnique({ where: { userId: guest.userId }, select: { yearsExperience: true, country: true } });
  if (!profile) return NextResponse.json({ error: "no_guest" }, { status: 401 });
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
