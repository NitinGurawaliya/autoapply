"use client";

import { useApplicationsSummary } from "@/components/applications-summary";
import { SentCount } from "@/components/patterns/sent-count";

/**
 * "19 sent today · 3 in progress" under the Applications title. It starts from the server's numbers and follows the
 * shell's 5-second poll (components/applications-summary.tsx), so it changes as the agent works, without a refresh.
 * What is left of the daily limit shows only as it comes near (24 Oct, owner).
 */
export function ApplicationsSub({ sent, working, used, cap }: { sent: number; working: number; used: number; cap: number }) {
  const { sentToday, inProgress } = useApplicationsSummary();
  const liveWorking = inProgress ?? working;
  // Applications started since the page loaded count against the limit too.
  const liveUsed = used + Math.max(0, (sentToday ?? sent) + liveWorking - (sent + working));
  const left = used >= cap || liveUsed >= cap ? "Done for today" : cap - liveUsed <= 5 ? `${cap - liveUsed} left` : null;
  return (
    <>
      <SentCount initial={sent} /> sent today
      {left ? ` · ${left}` : null}
      {liveWorking > 0 ? ` · ${liveWorking} in progress` : null}
    </>
  );
}
