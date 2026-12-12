import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { dailySent, dailyUsage, loadRules } from "@/modules/governance";
import { TitleTopBar } from "@/components/patterns/top-bar";
import { ApplicationsList } from "./applications-list";
import { ApplicationsShell } from "./applications-shell";
import { EmptyState } from "@/components/patterns/content";
import { WingmanFace } from "@/components/brand/face";
import { GuestSheetButton } from "@/components/guest-sheet";
import { currentGuest, guestOnboardingEnabled } from "@/lib/guest";

// The list lives in the layout so that, on a large screen, it stays beside the application opened from it
// (applications-shell.tsx). On a phone the shell shows the list at /applications and only the application under it.
export default async function ApplicationsLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) {
    // D5 guest feed: a guest has sent nothing yet; the way to start is the same sign-in sheet (the proxy keeps a guest
    // off every application's own page).
    if (!guestOnboardingEnabled() || !(await currentGuest())) redirect("/sign-in");
    return (
      <>
        <TitleTopBar title="Applications" />
        <EmptyState
          art={<WingmanFace expression="idle" size={72} className="mb-5" />}
          headingLevel="h2"
          title="Nothing sent yet"
          text="Sign in with your WhatsApp number and swipe right on a job. I'll fill in the form and send it, and it shows up here."
          actions={<GuestSheetButton>Sign in with WhatsApp</GuestSheetButton>}
        />
      </>
    );
  }
  const [used, sent, working] = await Promise.all([
    dailyUsage(user.id),
    dailySent(user.id),
    db.application.count({ where: { userId: user.id, status: { in: ["queued", "inspecting", "filling"] } } }),
  ]);
  const cap = loadRules().max_applications_per_day;
  // "19 sent today · Your agent is working on 3"; how many are left only as the daily limit comes near (24 Oct, owner).
  const sub = [`${sent} sent today`, used >= cap ? "Done for today" : cap - used <= 5 ? `${cap - used} left` : null, working > 0 ? `${working} in progress` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <ApplicationsShell
      list={
        <>
          <TitleTopBar title="Applications" sub={sub} />
          <ApplicationsList />
        </>
      }
    >
      {children}
    </ApplicationsShell>
  );
}
