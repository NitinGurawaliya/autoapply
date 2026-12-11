import { redirect } from "next/navigation";
import { getCurrentUser, signOut } from "@/lib/auth";
import { db } from "@/lib/db";
import { Button } from "@/components/ui/button";
import { Screen } from "@/components/patterns/layout";
import { ShareJobStrip } from "@/components/patterns/share-job-strip";
import { intentJob } from "@/modules/share";
import { businessChatUrl, whatsappOnboardingEnabled } from "@/modules/whatsapp";
import { ResumeUploadForm } from "./upload-form";

export default async function ResumePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  // Arrived from a share link's Apply (Phase U4): the job stays in view.
  const job = await intentJob();
  // Y12 (TDD 4.5 S2 item 6): the rest can be done in the chat, which starts at the first missing step.
  const chat = whatsappOnboardingEnabled() ? businessChatUrl() : null;
  // Wingman says hello once, to someone with no resume yet (journey "hello"); a replaced resume starts at the upload.
  const hello = !job && !(await db.profile.findUnique({ where: { userId: user.id }, select: { id: true } }));

  return (
    <Screen className="overflow-x-clip">
      {job ? <ShareJobStrip company={job.company} logoUrl={job.logoUrl} title={job.title} /> : null}
      <ResumeUploadForm
        hello={hello}
        forJob={Boolean(job)}
        whatsappUrl={chat ? `${chat}?text=Hi` : null}
        signOut={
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
        }
      />
    </Screen>
  );
}
