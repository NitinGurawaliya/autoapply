import { NextResponse } from "next/server";
import { clearGuestCookie, currentGuest, guestOnboardingEnabled, requestAddress, sameOrigin } from "@/lib/guest";
import { isSecureRequest } from "@/lib/phone-session";
import { allowGuestRead, deleteGuest } from "@/modules/guest";

// D5a (docs/journey/TDD.md 4.7, 6): "Start over" deletes the guest at once, its resume included, and clears the cookie.
export const runtime = "nodejs";

export async function DELETE(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const guest = await currentGuest();
  const limit = await allowGuestRead("delete", { guestUserId: guest?.userId ?? null, ip: requestAddress(req) });
  if (!limit.ok) return NextResponse.json({ error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  if (guest) await deleteGuest(guest.userId);
  return clearGuestCookie(NextResponse.json({ ok: true }), isSecureRequest(req));
}
