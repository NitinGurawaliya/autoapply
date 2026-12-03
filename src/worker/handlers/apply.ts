import type { Job } from "pg-boss";
import { notifyResult } from "@/lib/notify";
import { runApplication } from "@/modules/apply";

export async function handleApply(jobs: Job<{ applicationId: string; person?: boolean }>[]) {
  for (const job of jobs) {
    const applicationId = job.data.applicationId;
    console.log(`apply ${applicationId}`);
    try {
      await runApplication(applicationId, { person: job.data.person === true });
    } finally {
      // Phase Y, Y4: the run's end on WhatsApp for a linked user ("Sent", "Didn't go through", a handoff). Only queues a
      // job; never throws, so the run's own outcome is untouched.
      await notifyResult(applicationId);
    }
  }
}
