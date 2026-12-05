import type { Job } from "pg-boss";
import type { ResumeJob } from "@/modules/whatsapp/resume";
import { readResumeNow } from "@/modules/whatsapp/worker";

/**
 * Y13 (docs/whatsapp-onboarding/TDD.md 4.2, 4.5): a resume sent as a WhatsApp document. The bytes live in memory only;
 * the log line names the outcome and the user id's last 4 characters, never a filename, a byte of text, an email or a number.
 */
export async function handleWhatsAppResume(jobs: Job<ResumeJob>[]) {
  for (const job of jobs) {
    if (!job.data?.userId || !job.data.mediaId || !job.data.group) continue;
    const outcome = await readResumeNow(job.data);
    console.log(`whatsapp resume …${job.data.userId.slice(-4)}: ${outcome}`);
  }
}
