import { NextResponse } from "next/server";
import { appOrigin } from "@/lib/job-slug";
import { createSession, isSecureRequest, setSessionCookie } from "@/lib/phone-session";
import { phoneSignInEnabled, spendChatSignInLink } from "@/modules/whatsapp";

// Y11 (docs/whatsapp-onboarding/TDD.md 4.9, 6): the one-time link `app` sends in the chat. The link opens
// /sign-in?link=<token>, whose button posts the token here, so a link scanner that only opens the page never spends it.
export const runtime = "nodejs";

export async function POST(req: Request) {
  // Not req.url: behind a proxy on our own server its host is localhost.
  const base = appOrigin();
  const back = (reason: string) => NextResponse.redirect(new URL(`/sign-in?linkError=${reason}`, base), 303);
  if (!phoneSignInEnabled()) return back("unavailable");
  const form = await req.formData().catch(() => null);
  const token = form?.get("token");
  if (typeof token !== "string") return back("unknown");
  const spent = await spendChatSignInLink(token);
  if (!spent.ok) return back(spent.error);
  const session = await createSession(spent.userId, { secure: isSecureRequest(req) });
  // "/" sends the user on: the feed, or onboarding without a profile.
  return setSessionCookie(NextResponse.redirect(new URL("/", base), 303), session);
}
