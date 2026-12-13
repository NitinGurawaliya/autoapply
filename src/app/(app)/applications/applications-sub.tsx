"use client";

import { useApplicationsSummary } from "@/components/applications-summary";
import { SentCount } from "@/components/patterns/sent-count";

/**
 * "19 sent today · 3 in progress" under the Applications title. It starts from the server's numbers and follows the
 * shell's 5-second poll (components/applications-summary.tsx), so it changes as the agent works, without a refresh.
 * What is left of the daily limit shows only as it comes near (24 Oct, owner).
 */
export function ApplicationsSub({ sent, working, used, cap }: { sent: number; working: number; used: number; cap: number }) {
  const { inProgress, usedToday } = useApplicationsSummary();
  const liveWorking = inProgress ?? working;
  // The daily-cap count from the shell's poll (started today, not blocked); the page's own until it first returns.
  const liveUsed = usedToday ?? used;
  const left = liveUsed >= cap ? "Done for today" : cap - liveUsed <= 5 ? `${cap - liveUsed} left` : null;
  return (
    <>
      <SentCount initial={sent} /> sent today
      {left ? ` · ${left}` : null}
      {liveWorking > 0 ? ` · ${liveWorking} in progress` : null}
    </>
  );
}
