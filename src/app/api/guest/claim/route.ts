import { after, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { clearGuestCookie, currentGuest, guestOnboardingEnabled, takeClaimIntentCookie } from "@/lib/guest";
import { appOrigin } from "@/lib/job-slug";
import { isSecureRequest } from "@/lib/phone-session";
import { enqueueGuestWarm, enqueuePrescan } from "@/lib/queue";
import { claimGuest } from "@/modules/guest";

// D5a (docs/journey/TDD.md 4.6 step 5): the end of the sheet's own Google flow, its `redirectTo`. Re-review 1 (12 Dec):
// the claim happens here, not in a sign-in event, and only when `c` matches the intent cookie that this flow's button
// set (five minutes, cleared on the first visit). A cancelled flow never arrives here; any other Google sign-in
// redirects elsewhere; so an intent left behind is never used by someone else's sign-in.
export const runtime = "nodejs";

export async function GET(req: Request) {
  const next = new URL("/add-number", appOrigin());
  const secure = isSecureRequest(req);
  if (!guestOnboardingEnabled()) return NextResponse.redirect(next);
  const user = await getCurrentUser();
  const guest = await currentGuest();
  if (!user || !guest || guest.userId === user.id) return NextResponse.redirect(next);
  if (!(await takeClaimIntentCookie(guest, new URL(req.url).searchParams.get("c")))) return NextResponse.redirect(next);

  const claimed = await claimGuest(guest.userId, { kind: "user", userId: user.id }).catch((error) => {
    console.error(`google guest claim failed: ${error instanceof Error ? error.message.split("\n")[0].slice(0, 80) : "error"}`);
    return null;
  });
  if (!claimed?.ok) return NextResponse.redirect(next);
  after(async () => {
    await enqueuePrescan(claimed.userId, "resume").catch(() => undefined);
    await enqueueGuestWarm(claimed.userId).catch(() => undefined);
  });
  return clearGuestCookie(NextResponse.redirect(next), secure);
}
