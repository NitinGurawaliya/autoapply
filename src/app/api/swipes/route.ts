import { after, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { dropFromFeed, forgetFeed } from "@/lib/feed-cache";
import { swipeRight } from "@/modules/apply/lifecycle";
import { trackOf } from "@/modules/jobs/gate";
import { learnFromSwipes } from "@/modules/profile";

/**
 * What the swipe taught the feed (P8, no question asked): the user's last 30 days are read after the response, and a line
 * that lowers a skipped field's rank (or one an apply lifted) makes the cached feed rebuild. A failure here never shows.
 */
function learn(userId: string) {
  after(async () => {
    const { changed } = await learnFromSwipes(userId).catch(() => ({ changed: false }));
    if (changed) forgetFeed(userId);
  });
}

const bodySchema = z.object({
  jobId: z.string().min(1),
  direction: z.enum(["left", "right"]),
});

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const { jobId, direction } = parsed.data;

  if (direction === "left") {
    const job = await db.job.findUnique({ where: { id: jobId }, select: { source: true, title: true, track: true, roleFamily: true, readingCurrent: true } });
    if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });
    try {
      // The job's family at this moment (P8): it counts toward that field, whatever a later re-reading says.
      await db.swipe.create({ data: { userId: user.id, jobId, direction: "left", family: trackOf(job) } });
      dropFromFeed(user.id, jobId);
    } catch {
      return NextResponse.json({ error: "already_swiped" }, { status: 409 });
    }
    learn(user.id);
    return NextResponse.json({ ok: true });
  }

  const result = await swipeRight(user.id, jobId);
  if (result.ok) {
    // As a skip does: a refresh within the cache's minute must not show the job being applied to (25 Nov).
    dropFromFeed(user.id, jobId);
    learn(user.id);
    return NextResponse.json({ ok: true, applicationId: result.applicationId });
  }
  if (result.reason === "blocked") {
    // A full queue is a "try again later", not a refusal: nothing was saved and the card goes back to the deck.
    if (result.rule === "max_in_flight") return NextResponse.json({ ok: false, blocked: "max_in_flight" }, { status: 429 });
    // Free past its daily allowance (Phase B): nothing saved either; the card stays and the upgrade sheet opens.
    if (result.rule === "free_plan_daily_limit") return NextResponse.json({ ok: false, blocked: "free_plan_daily_limit" }, { status: 402 });
    return NextResponse.json({ ok: false, applicationId: result.applicationId, blocked: result.rule }, { status: 403 });
  }
  if (result.reason === "not_found") return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (result.reason === "already_swiped") return NextResponse.json({ error: "already_swiped" }, { status: 409 });
  if (result.reason === "profile_required") return NextResponse.json({ error: "profile_required" }, { status: 400 });
  return NextResponse.json({ error: "queue_failed" }, { status: 500 });
}
