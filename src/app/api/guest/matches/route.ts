import { NextResponse } from "next/server";
import { boardLabel } from "@/lib/board-label";
import { currentGuest, guestOnboardingEnabled, requestAddress } from "@/lib/guest";
import { allowGuestRead } from "@/modules/guest";
import { experienceChip, whereLabel } from "@/lib/job-facts";
import { guestMatches } from "@/modules/jobs";
import type { RevealPick } from "@/components/patterns/daily-reveal";

// D5 (docs/journey/TDD.md 4.5 step 5-6): a guest's count and its feed's cards (Skip only; Apply opens the sheet). 202 while `guest-warm` builds today's
// set (the page asks again for up to 20 s); `?fallback=1` once that wait ran out. A read never calls the model.
export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const guest = await currentGuest();
  if (!guest) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  const fallback = new URL(req.url).searchParams.get("fallback") === "1";
  // Re-review 2: the polling and, tighter, the fallback that ranks the open jobs.
  const limit = await allowGuestRead(fallback ? "fallback" : "matches", { guestUserId: guest.userId, ip: requestAddress(req) });
  if (!limit.ok) return NextResponse.json({ error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  const found = await guestMatches(guest.userId, fallback);
  if (!found) return NextResponse.json({ ready: false }, { status: 202, headers: { "Cache-Control": "no-store" } });
  const picks: RevealPick[] = found.jobs.map((job) => {
    const experience = experienceChip(job);
    return {
      id: job.id,
      company: job.company,
      logoUrl: job.logoUrl,
      title: job.title,
      board: boardLabel(job.source),
      place: whereLabel(job).split(",")[0].trim(),
      level: [experience.label, job.salary].filter(Boolean).join(" · ") || null,
      reason: job.reason,
      have: job.skills.have,
      parts: job.breakdown.parts.map((part) => ({ points: part.points, max: part.max })),
      score: job.score,
    };
  });
  // The feed's own cards (the guest feed, 12 Dec): the same items a signed-in deck gets, the guest's skips left out.
  return NextResponse.json({ ready: true, stats: found.stats, picks, jobs: found.jobs, degraded: found.degraded }, { headers: { "Cache-Control": "no-store" } });
}
