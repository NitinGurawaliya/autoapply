import { redirect } from "next/navigation";
import { NeedsInputDialog } from "@/components/needs-input-dialog";
import { NeedsInputNotifier } from "@/components/notifications";
import { SentCelebration } from "@/components/sent-celebration";
import { SignOutForm } from "@/components/sign-out-form";
import { getCurrentUser, signIn } from "@/lib/auth";
import { planOf, proPlanOn } from "@/modules/billing";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { ApplicationsSummaryProvider } from "@/components/applications-summary";
import { ShellProvider } from "@/components/patterns/shell-context";
import { AppNav } from "@/components/patterns/app-nav";
import { ShellMain } from "@/components/patterns/shell-main";
import { GuestSheetProvider, GuestSignInButton } from "@/components/guest-sheet";
import { googleMoveOpen } from "@/lib/google-move";
import { currentGuest, guestOnboardingEnabled, setClaimIntentCookie } from "@/lib/guest";

// One shell for every signed-in page (design/feed.html, applications.html): each page draws its own top bar
// (Discover, a title, or a back arrow) with the profile menu; the two-tab bar, the notifier and the input popup
// are mounted here once.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) {
    // D5 guest feed (docs/journey/TDD.md 4.5 step 6, 5): a guest gets the same nav and column, Sign in in the profile's
    // place, and the one sign-in sheet. No poller, no notifier: a guest has no applications. The proxy lets a guest reach
    // /feed and /applications only; every other page here still asks for an account.
    if (!guestOnboardingEnabled() || !(await currentGuest())) redirect("/sign-in");
    return (
      <ShellProvider value={{ name: null, email: "", signOut: null, companies: companyPagesEnabled(), search: searchPagesEnabled() }}>
        <GuestSheetProvider googleSignIn={googleMoveOpen() ? googleSignInForGuest : null}>
          <AppNav profile={<GuestSignInButton />} />
          <ShellMain>{children}</ShellMain>
        </GuestSheetProvider>
      </ShellProvider>
    );
  }
  // Wingman Pro shows on the avatar and in the menu (design/journey.html .pro); with PRO_PLAN unset nothing changes.
  const pro = proPlanOn() ? await planOf(user.id).then((result) => result.plan === "pro", () => false) : false;

  return (
    <ApplicationsSummaryProvider>
      <ShellProvider value={{ name: user.name, email: user.email, signOut: <SignOutForm />, companies: companyPagesEnabled(), search: searchPagesEnabled(), pro }}>
        {/* The floating nav (owner, 12 Dec, /dev/nav): one top bar at every size. */}
        <AppNav />
        <ShellMain>{children}</ShellMain>
        <NeedsInputNotifier />
        <NeedsInputDialog />
        {/* The "Sent!" moment, wherever the user is, when an application goes out. */}
        <SentCelebration />
      </ShellProvider>
    </ApplicationsSummaryProvider>
  );
}

/**
 * TDD 4.6 step 5, while the move is open: Google with the guest cookie kept; the flow's redirect claims the guest. The
 * claim intent is bound to this one OAuth flow: a cookie, and the same value in the flow's own redirect, where the claim
 * happens (api/guest/claim). A cancelled flow never gets there. Someone already signed in never gets a claim intent.
 */
async function googleSignInForGuest() {
  "use server";
  const current = (await getCurrentUser()) ? null : await currentGuest();
  const intent = current ? await setClaimIntentCookie(current) : null;
  await signIn("google", { redirectTo: intent ? `/api/guest/claim?c=${encodeURIComponent(intent)}` : "/add-number" });
}
