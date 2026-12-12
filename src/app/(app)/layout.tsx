import { redirect } from "next/navigation";
import { NeedsInputDialog } from "@/components/needs-input-dialog";
import { NeedsInputNotifier } from "@/components/notifications";
import { SentCelebration } from "@/components/sent-celebration";
import { SignOutForm } from "@/components/sign-out-form";
import { getCurrentUser } from "@/lib/auth";
import { planOf, proPlanOn } from "@/modules/billing";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { ApplicationsSummaryProvider } from "@/components/applications-summary";
import { ShellProvider } from "@/components/patterns/shell-context";
import { AppNav } from "@/components/patterns/app-nav";
import { ShellMain } from "@/components/patterns/shell-main";

// One shell for every signed-in page (design/feed.html, applications.html): each page draws its own top bar
// (Discover, a title, or a back arrow) with the profile menu; the two-tab bar, the notifier and the input popup
// are mounted here once.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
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
