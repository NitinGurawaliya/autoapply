import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { funnelSource, track } from "@/lib/funnel";
import { inAppBrowser } from "@/lib/in-app-browser";
import { shareLinksEnabled } from "@/lib/share-gate";
import { isBot, newVisitorId, VISITOR_COOKIE, VISITOR_MAX_AGE_S, visitorId } from "@/lib/visitor";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ jobId: z.string().regex(/^[a-z0-9]{20,40}$/), source: z.string().max(20).nullish() });

/**
 * One view of a job page (app/j/[slug]/share-view.tsx), for the share funnel. Gives the visitor their random id the
 * first time (lib/visitor.ts). A browser that says it is a bot is not counted.
 */
export async function POST(request: Request) {
  const done = new NextResponse(null, { status: 204 });
  const agent = request.headers.get("user-agent");
  if (!shareLinksEnabled() || isBot(agent)) return done;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const { jobId, source } = parsed.data;
  const [user, known, job] = await Promise.all([getCurrentUser(), visitorId(), db.job.findUnique({ where: { id: jobId }, select: { id: true } })]);
  if (!job) return done;
  const visitor = known ?? newVisitorId();
  if (!known) done.cookies.set(VISITOR_COOKIE, visitor, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: VISITOR_MAX_AGE_S });
  await track("view", { jobId, visitorId: visitor, userId: user?.id ?? null, source: funnelSource(source), detail: !user && inAppBrowser(agent) ? "in_app_browser" : null });
  return done;
}
