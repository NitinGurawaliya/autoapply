import { MediaError, MEDIA_MAX_BYTES, type MediaErrorKind } from "./client";
import { copy } from "./copy";

/**
 * Y13 (docs/whatsapp-onboarding/TDD.md 4.2, 4.5 S1 steps 4-5 and S3, 4.9, 4.10): a resume sent as a WhatsApp document.
 * The chat checks the webhook's mime and size and queues `whatsapp-resume`; the job downloads the bytes (client.ts
 * downloadMedia, memory only), reads them through the profile's own `ingestResume`, asks for the first feed, and puts one
 * internal event (`resume_read` or `resume_failed`) into the user's inbound group, so its reply is serialised with the
 * user's own messages. Dependencies come in, so every case is tested offline (scripts/whatsapp-test.ts). Nothing here
 * logs a filename, the resume's text, an email or a number.
 */

export type ResumeFailure = MediaErrorKind | "read_failed";

/** The `whatsapp-resume` job. `group` is the user's inbound group (phoneKey), never the number. */
export type ResumeJob = { userId: string; mediaId: string; group: string; emailLater: boolean };

/** An event the worker puts into a user's `whatsapp-inbound` group instead of a message from them (TDD 4.2). */
export type InternalEvent = { internal: "resume_read"; userId: string } | { internal: "resume_failed"; userId: string; failure: ResumeFailure } | { internal: "feed_ready"; userId: string };

export function isInternalEvent(data: unknown): data is InternalEvent {
  if (!data || typeof data !== "object") return false;
  const value = data as { internal?: unknown; userId?: unknown };
  return (value.internal === "resume_read" || value.internal === "resume_failed" || value.internal === "feed_ready") && typeof value.userId === "string";
}

/** The webhook's mime and size, before anything is queued: W6a for anything not a PDF, W6b over 5 MB (the download checks again). */
export function documentProblem(doc: { mime?: string; size?: number }): "not_pdf" | "too_big" | null {
  if ((doc.mime ?? "").split(";")[0].trim().toLowerCase() !== "application/pdf") return "not_pdf";
  if (typeof doc.size === "number" && doc.size > MEDIA_MAX_BYTES) return "too_big";
  return null;
}

/** Meta's media ids are digits; anything else in a button id is not ours. */
export const isMediaId = (value: string) => /^\d{1,32}$/.test(value);

export type ResumeDeps = {
  download: (mediaId: string) => Promise<Uint8Array>;
  ingest: (userId: string, bytes: Uint8Array, options: { emailLater: boolean; nameFallback: string | null; isTest: boolean }) => Promise<{ ok: true } | { ok: false; failure: string }>;
  /** The account's name (the WhatsApp profile name for a phone-made user): the resume's name when it has none. */
  nameOf: (userId: string) => Promise<string | null>;
  /** A phone-made user on a test number gets a test profile (Y10 phoneUserIsTest). */
  isTest: (userId: string) => Promise<boolean>;
  prescan: (userId: string) => Promise<void>;
  notify: (event: InternalEvent, group: string) => Promise<void>;
};

/** One `whatsapp-resume` job. Returns the outcome word for the log line (`resume_read`, `resume_failed:<kind>`). */
export async function readWhatsAppResume(job: ResumeJob, deps: ResumeDeps): Promise<string> {
  const fail = async (failure: ResumeFailure) => {
    await deps.notify({ internal: "resume_failed", userId: job.userId, failure }, job.group);
    return `resume_failed:${failure}`;
  };
  let bytes: Uint8Array;
  try {
    bytes = await deps.download(job.mediaId);
  } catch (error) {
    return fail(error instanceof MediaError ? error.kind : "download_failed");
  }
  try {
    const [nameFallback, isTest] = await Promise.all([deps.nameOf(job.userId), deps.isTest(job.userId)]);
    const result = await deps.ingest(job.userId, bytes, { emailLater: job.emailLater, nameFallback, isTest });
    // Every reader failure (a scan with no text, the model failing, no name anywhere) is the same to the user: W6c.
    if (!result.ok) return fail("read_failed");
  } catch {
    return fail("read_failed");
  }
  // The first feed is built while the user answers (as the web upload does); a failure here never undoes the resume.
  await deps.prescan(job.userId).catch(() => undefined);
  await deps.notify({ internal: "resume_read", userId: job.userId }, job.group);
  return "resume_read";
}

/** What an internal event says in the chat for a user who is not onboarding (S3). Y14 adds the onboarding steps. */
export function resumeEventReply(event: InternalEvent): string {
  if (event.internal !== "resume_failed") return copy.resumeUpdated;
  switch (event.failure) {
    case "not_pdf":
      return copy.resumeNotPdf;
    case "too_big":
      return copy.resumeTooBig;
    case "read_failed":
      return copy.resumeUnreadable;
    default:
      return copy.resumeNotReceived;
  }
}
