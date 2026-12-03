import { z } from "zod";
import { db } from "@/lib/db";
import { enqueueApply } from "@/lib/queue";
import { writeEvent } from "@/modules/governance";
import { upsert } from "./answerBank";
import { EMPLOYER_VERIFIED_KEY, ONE_TIME_CODE_KEY } from "./questionKey";

/**
 * The one place a user's answers to a paused application are saved and the run resumed: `POST /api/applications/:id/answers`
 * (the app's "needs you" sheet) and the WhatsApp chat (Phase Y, Y4, docs/whatsapp/TDD.md 4.4 ask) both call it, so an answer
 * given in either place does exactly the same thing. Moved here from the route unchanged; `via` and `resume` are the chat's.
 *
 *   a code      the worker holding the form open gets it (never stored in the answer bank); expired, the run starts again;
 *   verified    the employer-account email was verified (Phase V): the run goes again and signs in;
 *   answers     each saved as the user's own (`source = user`), one "answer" event with the keys (never the answers), the run
 *               queued, and every other application waiting on one of those questions released (T56).
 *
 * `via: "whatsapp"` puts "via whatsapp" in the event's message, so the application page shows where the answer came from.
 * `resume: false` (the chat, one question at a time) saves the answers and writes their event but leaves the application
 * waiting; the chat's last answer resumes it, with `releaseKeys` naming every question answered in the chat.
 */

// Matches CODE_WAIT_MS in modules/apply/runner.ts (not imported: the runner pulls Playwright into the web bundle).
const CODE_WAIT_MS = 10 * 60 * 1000;

export const answerRowSchema = z.object({
  key: z.string().min(1).max(80),
  answer: z.string().trim().min(1).max(2000),
  // Form labels can be long (a 744-character Okta conflict-of-interest question). The text is only shown on the
  // answers page (answers are matched by a hash of the label), so a long one is shortened, never refused.
  question: z.string().max(5000).optional().transform((text) => text?.slice(0, 1000)),
});
export type AnswerRow = z.infer<typeof answerRowSchema>;

export type SubmitAnswersInput = {
  userId: string;
  applicationId: string;
  /** null: the request's body did not parse; answered 400 after the application checks, as the route always did. */
  answers: AnswerRow[] | null;
  via?: "whatsapp";
  /** Default true. False: save and record, leave the application waiting (the chat's answers before its last). */
  resume?: boolean;
  /** The keys that release other waiting applications; default the keys of `answers`. */
  releaseKeys?: string[];
};

export type SubmitAnswersResult =
  | { ok: true; applicationId: string; queueJobId?: string | null; released?: number; expired?: boolean }
  | { ok: false; error: string; status: 404 | 409 | 400 | 500 };

const plural = (count: number) => `${count} question${count === 1 ? "" : "s"}`;

export async function submitAnswers(input: SubmitAnswersInput): Promise<SubmitAnswersResult> {
  const { userId } = input;
  const resume = input.resume !== false;
  const via = input.via ? ` via ${input.via}` : "";
  const application = await db.application.findFirst({
    where: { id: input.applicationId, userId },
    select: { id: true, status: true, updatedAt: true, jobId: true },
  });
  if (!application) return { ok: false, error: "not_found", status: 404 };
  if (application.status !== "needs_input") return { ok: false, error: "not_waiting", status: 409 };
  if (!input.answers) return { ok: false, error: "invalid", status: 400 };
  const answers = input.answers;

  // A worker is holding the form open for an emailed code: hand the code over; never store it in the answer bank.
  const code = answers.find((row) => row.key === ONE_TIME_CODE_KEY);
  if (code) {
    // The app's sheet writes no event for a code; a code given on WhatsApp says so (TDD 4.11), never the code itself.
    if (input.via) await writeEvent(application.id, "answer", `You entered the security code${via}`);
    const waiting = Date.now() - application.updatedAt.getTime() < CODE_WAIT_MS;
    if (waiting) {
      await db.application.update({
        where: { id: application.id },
        data: { verificationCode: code.answer, status: "filling", pendingQuestions: [] },
      });
      return { ok: true, applicationId: application.id };
    }
    await db.application.update({
      where: { id: application.id },
      data: { status: "queued", pendingQuestions: [], error: "Security code expired; starting again" },
    });
    const retryJobId = await enqueueApply(application.id);
    if (!retryJobId) return { ok: false, error: "queue_failed", status: 500 };
    return { ok: true, applicationId: application.id, expired: true };
  }

  // Phase V: the user verified the email an employer sent for the account the agent made. Not an answer for the bank:
  // the application runs again and signs in (accountStep.ts); still unverified, it asks again.
  if (answers.some((row) => row.key === EMPLOYER_VERIFIED_KEY)) {
    await writeEvent(application.id, "answer", `You verified your email for the employer account${via}`);
    await db.application.update({ where: { id: application.id }, data: { status: "queued", pendingQuestions: [], error: null } });
    const verifiedJobId = await enqueueApply(application.id);
    if (!verifiedJobId) return { ok: false, error: "queue_failed", status: 500 };
    return { ok: true, applicationId: application.id };
  }

  // The job these answers were given for: a question that depends on the company, city or country is only reused
  // for a job where that matches (modules/apply/recall.ts).
  const job = await db.job.findUnique({ where: { id: application.jobId }, select: { title: true, location: true, country: true, company: { select: { name: true } } } });
  const jobContext = job ? { company: job.company.name, title: job.title, location: job.location, country: job.country } : null;
  try {
    // Together, one per key (the last, as the loop kept): each is a round trip to the database (e2e 18 Nov).
    const rows = [...new Map(answers.map((row) => [row.key, row])).values()];
    await Promise.all(
      rows.map((row) =>
        upsert(userId, {
          key: row.key,
          question: row.question?.trim() || row.key,
          answer: row.answer,
          source: "user",
          context: jobContext,
        }),
      ),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid";
    return { ok: false, error: message, status: 400 };
  }

  // Which questions the user answered for this application (keys only, never the answers): the runner gives up on a
  // question only when it was answered here twice and still does not fit the form (runner.ts repeatedQuestion).
  const answeredEvent = () =>
    answers.length > 0 ? writeEvent(application.id, "answer", `You answered ${plural(answers.length)}${via}`, undefined, { keys: answers.map((row) => row.key) }) : Promise.resolve(null);
  if (!resume) {
    await answeredEvent();
    return { ok: true, applicationId: application.id };
  }

  // Independent writes go together (e2e verify, 18 Nov: this Save took 2.5 s warm, about 10 sequential round trips).
  await Promise.all([
    answeredEvent(),
    db.application.update({
      where: { id: application.id },
      data: { status: "queued", pendingQuestions: [], error: null },
    }),
  ]);
  // One answer releases every other application waiting on the same question (T56): they run again and use it
  // (anything else they still miss is asked then). One waiting for an emailed code is left alone.
  const answered = new Set(input.releaseKeys ?? answers.map((row) => row.key));
  const [queueJobId, waiting] = await Promise.all([
    enqueueApply(application.id),
    db.application.findMany({ where: { userId, status: "needs_input", id: { not: application.id } }, select: { id: true, pendingQuestions: true } }),
  ]);
  if (!queueJobId) return { ok: false, error: "queue_failed", status: 500 };

  const release = waiting.filter((other) => {
    const keys = Array.isArray(other.pendingQuestions) ? other.pendingQuestions.map((question) => (question as { key?: string })?.key) : [];
    return !keys.includes(ONE_TIME_CODE_KEY) && keys.some((key) => key && answered.has(key));
  });
  const sent = await Promise.all(
    release.map(async (other) => {
      await Promise.all([
        db.application.update({ where: { id: other.id }, data: { status: "queued", pendingQuestions: [], error: null } }),
        writeEvent(other.id, "resolve", "Answered on another application; running again"),
      ]);
      return enqueueApply(other.id);
    }),
  );
  const released = sent.filter(Boolean).length;
  return { ok: true, applicationId: application.id, queueJobId, released };
}
