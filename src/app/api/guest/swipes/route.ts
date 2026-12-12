import { NextResponse } from "next/server";
import { z } from "zod";
import { currentGuest, guestOnboardingEnabled, requestAddress, sameOrigin } from "@/lib/guest";
import { allowGuestRead, guestSwipe } from "@/modules/guest";

// D5 guest feed (docs/journey/TDD.md 4.5 step 6, 6): a guest's Skip. Apply is refused (403 sign_in_required) before
// anything else: a guest never applies, and /api/swipes itself answers a guest 401 (no account).
export const runtime = "nodejs";

const body = z.object({ jobId: z.string().min(1).max(40), direction: z.enum(["left", "right"]) });

export async function POST(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const guest = await currentGuest();
  if (!guest) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  if (parsed.data.direction === "right") return NextResponse.json({ error: "sign_in_required" }, { status: 403 });
  const limit = await allowGuestRead("swipe", { guestUserId: guest.userId, ip: requestAddress(req) });
  if (!limit.ok) return NextResponse.json({ error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  const result = await guestSwipe(guest.userId, parsed.data.jobId, parsed.data.direction);
  if (result.ok) return NextResponse.json({ ok: true });
  if (result.error === "not_found") return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (result.error === "already_swiped") return NextResponse.json({ error: "already_swiped" }, { status: 409 });
  return NextResponse.json({ error: "sign_in_required" }, { status: 403 });
}
