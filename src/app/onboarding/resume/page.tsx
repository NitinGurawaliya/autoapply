import { redirect } from "next/navigation";
import { getCurrentUser, signOut } from "@/lib/auth";
import { db } from "@/lib/db";
import { currentGuest, guestOnboardingEnabled, guestToken } from "@/lib/guest";
import { Button } from "@/components/ui/button";
import { Screen } from "@/components/patterns/layout";
import { ShareJobStrip } from "@/components/patterns/share-job-strip";
import { intentJob } from "@/modules/share";
import { businessChatUrl, whatsappOnboardingEnabled } from "@/modules/whatsapp";
import { ResumeUploadForm } from "./upload-form";

export default async function ResumePage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const user = await getCurrentUser();
  // The public site's "See jobs that fit me" (components/site, from=site): for a user who already has a profile it means
  // the feed, not the replace-resume page. Without a profile it stays the resume step, as for everyone else.
  if (user?.hasProfile && (await searchParams).from === "site") redirect("/feed");
  // D5 (docs/journey/TDD.md 4.4, 4.5): signed out, the resume comes first. A guest back within the day goes on to "This
  // is you?" with its fixes kept; a cookie that finds nobody (deleted after a day) starts from zero, and says so.
  const guestFlow = !user && guestOnboardingEnabled();
  if (!user && !guestFlow) redirect("/sign-in");
  const guest = guestFlow ? await currentGuest() : null;
  if (guest && (await db.profile.findUnique({ where: { userId: guest.userId }, select: { id: true } }))) redirect("/onboarding/confirm");
  const expired = guestFlow && !guest && Boolean(await guestToken());

  // Arrived from a share link's Apply (Phase U4): the job stays in view.
  const job = await intentJob();
  // Y12 (TDD 4.5 S2 item 6): the rest can be done in the chat, which starts at the first missing step.
  const chat = whatsappOnboardingEnabled() ? businessChatUrl() : null;
  // Wingman says hello once, to someone with no resume yet (journey "hello"); a replaced resume starts at the upload.
  const hello = !job && !expired && (guestFlow || !(await db.profile.findUnique({ where: { userId: user!.id }, select: { id: true } })));

  return (
    <Screen className="overflow-x-clip">
      {job ? <ShareJobStrip company={job.company} logoUrl={job.logoUrl} title={job.title} /> : null}
      <ResumeUploadForm
        hello={hello}
        forJob={Boolean(job)}
        whatsappUrl={chat ? `${chat}?text=Hi` : null}
        guest={guestFlow ? { expired } : null}
        signOut={
          guestFlow ? null : (
            <form
              action={async () => {
                "use server";
                await signOut({ redirectTo: "/sign-in" });
              }}
            >
              <Button type="submit" variant="quiet" size="text" className="text-sm">
                Sign out
              </Button>
            </form>
          )
        }
      />
    </Screen>
  );
}
