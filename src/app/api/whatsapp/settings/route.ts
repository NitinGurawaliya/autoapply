import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { linkStatus, updateSettings, whatsappEnabled } from "@/modules/whatsapp";

// Phase Y, Y3 and Y5 (docs/whatsapp/TDD.md 4.1 item 10, 6): the morning time, the user's zone, the drops a day (0 to the
// whatsapp_drops_per_day rule) and the pause (an ISO instant up to 90 days ahead, or null to resume). Scoped to the signed-in
// user; the Account card's Pause and Resume call it.
export const dynamic = "force-dynamic";

const bodySchema = z
  .object({
    /** HH:mm in the user's zone. */
    morningAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    /** An IANA zone, "Asia/Kolkata"; the module checks that the runtime knows it. */
    timezone: z.string().min(1).max(64).optional(),
    /** 0 to the rule; the module checks the bound. */
    dropsPerDay: z.number().int().min(0).max(10).optional(),
    /** Until when nothing is sent on its own; null resumes. */
    pausedUntil: z.iso.datetime({ offset: true }).nullable().optional(),
    /** Y12: Stop messages (true) or start them again (false), as STOP and START in the chat. */
    stopped: z.boolean().optional(),
  })
  .strict()
  .refine((body) => body.morningAt !== undefined || body.timezone !== undefined || body.dropsPerDay !== undefined || body.pausedUntil !== undefined || body.stopped !== undefined);

export async function PATCH(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!whatsappEnabled()) return NextResponse.json({ error: "disabled" }, { status: 503 });
  const limit = await rateLimit(`wa-settings:${user.id}`, 30, 3600);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const outcome = await updateSettings(user.id, parsed.data);
  if (outcome === "invalid") return NextResponse.json({ error: "invalid" }, { status: 400 });
  if (outcome === "no_link") return NextResponse.json({ error: "not_linked" }, { status: 404 });
  return NextResponse.json(await linkStatus(user.id), { headers: { "Cache-Control": "no-store" } });
}
