import { auth } from "@/lib/auth";
import { NextResponse, type NextRequest } from "next/server";
import { mockFormEnabled } from "@/lib/mock-gate";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { guestOnboardingEnabled } from "@/lib/guest-gate";
import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { shareLinksEnabled } from "@/lib/share-gate";
import { newVisitorId, VISITOR_COOKIE, VISITOR_MAX_AGE_S } from "@/lib/visitor";

export default auth(async (req) => {
  const { pathname } = req.nextUrl;
  // Switched off (production): a real 404 status, not a "not found" page answered with 200 (16 Oct QA).
  if (pathname.startsWith("/mock")) return mockFormEnabled() ? NextResponse.next() : new NextResponse("Not found", { status: 404 });
  // The UI gallery (src/app/dev/ui) holds no data and is a 404 in production: open it without signing in in development.
  if (pathname.startsWith("/dev/") && process.env.NODE_ENV !== "production") return NextResponse.next();
  // The company pages (Phase W): public for everyone, signed in or not; a real 404 while switched off.
  if (pathname === "/companies" || pathname.startsWith("/companies/")) return companyPagesEnabled() ? NextResponse.next() : new NextResponse("Not found", { status: 404 });
  // Share links (Phase U): public for everyone, signed in or not, with or without a profile; a 404 while switched off.
  if (pathname.startsWith("/j/")) {
    if (!shareLinksEnabled()) return new NextResponse("Not found", { status: 404 });
    return withVisitor(req);
  }
  // Job search (Phase Q): public, signed in or not, with the share pages' visitor id.
  if (pathname === "/search" || pathname.startsWith("/search/")) {
    if (!searchPagesEnabled()) return new NextResponse("Not found", { status: 404 });
    return withVisitor(req);
  }

  // The public site (docs/tasks/11-landing.md, L1): the blog and the legal pages, for everyone, signed in or not.
  if (pathname === "/blog" || pathname.startsWith("/blog/") || pathname === "/privacy" || pathname === "/terms") return NextResponse.next();
  // The share card (app/opengraph-image.tsx, twitter-image.tsx): X, LinkedIn and WhatsApp fetch it signed out, at any
  // depth (a page with its own card serves it under its own path).
  if (/(^|\/)(opengraph|twitter)-image(\/|$)/.test(pathname)) return NextResponse.next();

  const signedIn = Boolean(req.auth?.user?.id);

  if (!signedIn) {
    // "/" is the landing page for a visitor; a signed-in user is sent on to the feed below.
    if (pathname === "/sign-in" || pathname === "/") return NextResponse.next();
    // D5 (docs/journey/TDD.md 4.5): the resume first, signed out. The pages find the guest by its cookie themselves (no
    // guest there: /sign-in or the upload). The guest feed (12 Dec): Discover and the Applications list, nothing under them.
    if (guestOnboardingEnabled() && (pathname === "/onboarding/resume" || pathname === "/onboarding/confirm" || pathname === "/feed" || pathname === "/applications")) return NextResponse.next();
    const url = req.nextUrl.clone();
    url.pathname = "/sign-in";
    url.search = "";
    return NextResponse.redirect(url);
  }

  // The session read already says whether a profile exists (lib/auth.ts getSessionAndUser): no query here.
  const profile = req.auth!.user!.hasProfile;
  const home = profile ? "/feed" : "/onboarding/resume";

  if (pathname === "/sign-in" || pathname === "/") {
    const url = req.nextUrl.clone();
    url.pathname = home;
    url.search = "";
    return NextResponse.redirect(url);
  }

  // The public site's "See jobs that fit me" (components/site, from=site): for a user who already has a profile it means
  // the feed, not the replace-resume page. Without a profile it stays the resume step, as for everyone else.
  if (profile && pathname === "/onboarding/resume" && req.nextUrl.searchParams.get("from") === "site") {
    const url = req.nextUrl.clone();
    url.pathname = "/feed";
    url.search = "";
    return NextResponse.redirect(url);
  }

  // Account stays open without a profile, so someone who never finished onboarding can still export or delete their
  // data (16 Oct QA).
  // Y12: /add-number too, where a Google sign-in during the move adds its number; Y16: /change-number, an account page.
  if (!profile && pathname !== "/onboarding/resume" && pathname !== "/account" && pathname !== "/add-number" && pathname !== "/change-number") {
    const url = req.nextUrl.clone();
    url.pathname = "/onboarding/resume";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
});

/** The funnel's random visitor id (U7): set on the response, and on this request so the page already sees it. */
function withVisitor(req: NextRequest) {
  if (req.cookies.get(VISITOR_COOKIE)) return NextResponse.next();
  const id = newVisitorId();
  const headers = new Headers(req.headers);
  headers.set("cookie", [req.headers.get("cookie"), `${VISITOR_COOKIE}=${id}`].filter(Boolean).join("; "));
  const response = NextResponse.next({ request: { headers } });
  response.cookies.set(VISITOR_COOKIE, id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: VISITOR_MAX_AGE_S });
  return response;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
