import { redirect } from "next/navigation";
import { NeedsInputDialog } from "@/components/needs-input-dialog";
import { NeedsInputNotifier } from "@/components/notifications";
import { SentCelebration } from "@/components/sent-celebration";
import { SignOutForm } from "@/components/sign-out-form";
import { getCurrentUser } from "@/lib/auth";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { ApplicationsSummaryProvider } from "@/components/applications-summary";
import { ShellProvider } from "@/components/patterns/shell-context";
import { DesktopNav } from "@/components/patterns/desktop-nav";
import { ShellMain } from "@/components/patterns/shell-main";
import { TabBar } from "@/components/patterns/tab-bar";

// One shell for every signed-in page (design/feed.html, applications.html): each page draws its own top bar
// (Discover, a title, or a back arrow) with the profile menu; the two-tab bar, the notifier and the input popup
// are mounted here once.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");

  return (
    <ApplicationsSummaryProvider>
      <ShellProvider value={{ name: user.name, email: user.email, signOut: <SignOutForm />, companies: companyPagesEnabled(), search: searchPagesEnabled() }}>
        {/* From 1024 px up: a top bar instead of the tab bar, and two columns on Discover and Applications (design/desktop.html). */}
        <DesktopNav />
        <ShellMain>{children}</ShellMain>
        <TabBar />
        <NeedsInputNotifier />
        <NeedsInputDialog />
        {/* The "Sent!" moment, wherever the user is, when an application goes out. */}
        <SentCelebration />
      </ShellProvider>
    </ApplicationsSummaryProvider>
  );
}
