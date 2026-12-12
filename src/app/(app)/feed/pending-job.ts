"use server";

import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";

/**
 * "Two things, once" names the job it will send from the database, never from the tab's storage, so the screen always
 * names the job that "Send it" applies (security review, 12 Dec, L1). Signed-in users only; an open job only.
 */
export async function pendingJob(jobId: string): Promise<{ title: string; company: string } | null> {
  if (!(await getCurrentUser())) return null;
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(jobId)) return null;
  const job = await db.job.findUnique({ where: { id: jobId }, select: { title: true, closedAt: true, company: { select: { name: true } } } });
  if (!job || job.closedAt) return null;
  return { title: job.title, company: job.company.name };
}
