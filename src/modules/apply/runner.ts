import { listingState } from "@/modules/jobs";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { enqueueApply, HANDOFF_BOARDS, PERSON_HANDOFF } from "@/lib/queue";
import { storage } from "@/lib/storage";
import { notifyNeedsInput } from "@/lib/notify";
import { customQuestionKey, EMPLOYER_VERIFIED_KEY, ONE_TIME_CODE_KEY, upsert } from "@/modules/answers";
import { check, loadRules, sourceRules, writeEvent } from "@/modules/governance";
import { AccountVerificationError, BotCheckError, CaptchaRejectedError, MaybeSentError, NeedsAnswerError, NoRetryError, NotRecordedError, NotSentError, RefusedError, SiteDownError, type FilledField, type PendingQuestion, type ResolvedValue } from "./adapter";
import { isLetterFile, LETTER_FILE, letterPdf } from "./letter";
import { guessable, guessAnswers } from "./guess";
import { ACKNOWLEDGEMENT_KEY } from "./acknowledgement";
import { EMPLOYER_ACCOUNTS_KEY } from "@/modules/accounts/permission";
import { decideAfterError, rerunsInRow, SUBMIT_ATTEMPT } from "./outcome";
import { uploadResume } from "./adapters/mock";
import { livePage, openBrowser } from "./browser";
import { boardSupported } from "./lifecycle";
import { pickAdapter } from "./pick";
import { jobQuestions, questionsCached } from "./questions";
import { earlierAnswersOf, resolveForm } from "./resolveForm";
import { formUrlAllowed, mockSiteOf } from "./urls";
import { LockStopped, withSubmitLock } from "./submitLock";
import { sendPush } from "@/lib/push";
import { markStopped } from "@/modules/sources";
import { SITE_INFO, SITES } from "@/modules/sources/sites";
import { isSignedInApplySite, runGate, type SignedInApplySite } from "./sites/gate";
import { driverOf } from "./sites/drivers";
import { applyBody, DirectTransient, DirectUnsure, NaukriDirect, naukriDirectOn, replyShape, type DirectReply } from "./sites/naukriDirect";
import { HiristCheck, HiristDirect, hiristDirectOn, hiristShape, readHiristApply } from "./sites/hiristDirect";
import { answerOf, answerText, responseBody, screeningOf, type ScreeningAnswer } from "./sites/hiristScreening";
import { founditAnswer, FounditDirect, founditReplyShape, FOUNDIT_TEXT_MAX, readFounditReply, type FounditRead } from "./sites/founditDirect";
import { linkedinAnswer, LinkedinDirect, linkedinSubmitBody, LINKEDIN_LINE_MAX, questionIdOfKey, readLinkedinForm, readLinkedinJob, readLinkedinQuestions, readLinkedinSubmit, type LinkedinQuestion, type LinkedinSubmitRead } from "./sites/linkedinDirect";
import { naukriOwnPage, questionnaireAnswer, questionnaireOf, questionOfReply, readApplyReply, replyInputFor, shapeOf, shortAnswer, TOO_LONG_CODE, validationErrorsOf } from "./sites/naukriChat";
import type { SiteStep, SiteWatch } from "./sites/siteApply";
import type { Answer, Profile } from "@prisma/client";
import type { FormField } from "./adapter";
import { trackSubmitted } from "@/lib/funnel";

/** The user (or a queue clear) cancelled this application while it was running. */
export class CancelledError extends Error {
  constructor() {
    super("Application was cancelled");
  }
}

// Every status write goes through here, so a cancel can never be overwritten by a run that is still going.
async function setApp(applicationId: string, data: Prisma.ApplicationUpdateManyMutationInput) {
  // A run never writes over a cancel, a confirmed submission or one that may have been sent (21 Oct: an old run wrote
  // "failed" over Sarvam AI after it had been confirmed sent). The run then stops as if cancelled.
  const result = await db.application.updateMany({ where: { id: applicationId, status: { notIn: ["cancelled", "submitted", "pending_verification"] } }, data });
  if (result.count === 0) throw new CancelledError();
}

/**
 * Records an outcome once Submit may have gone out (submitted or pending_verification), even over a cancel: the user
 * may press Cancel while the board receives it, and an application left "cancelled" could be retried and sent twice.
 */
export async function recordAfterSubmit(applicationId: string, data: Prisma.ApplicationUpdateManyMutationInput) {
  await db.application.updateMany({ where: { id: applicationId, status: { in: ["queued", "inspecting", "filling", "needs_input", "cancelled"] } }, data });
}

async function block(applicationId: string, rule: string, message: string) {
  await writeEvent(applicationId, "block", message, rule);
  await setApp(applicationId, { status: "blocked", error: rule });
}

export const CODE_WAIT_MS = 10 * 60 * 1000;

// The only time the runner holds a browser while waiting on the user: an emailed code is tied to this browser session.
export function codeRequester(applicationId: string) {
  return async (prompt: string) => {
    await setApp(applicationId, {
      status: "needs_input",
      verificationCode: null,
      pendingQuestions: [{ key: ONE_TIME_CODE_KEY, label: prompt, type: "text", required: true }],
    });
    await writeEvent(applicationId, "ask_user", "Waiting for the emailed security code");
    void notifyNeedsInput(applicationId, "code");
    const deadline = Date.now() + CODE_WAIT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const row = await db.application.findUnique({ where: { id: applicationId }, select: { verificationCode: true, status: true } });
      if (!row || row.status === "cancelled") throw new CancelledError();
      if (row.verificationCode) {
        await setApp(applicationId, { verificationCode: null, status: "filling", pendingQuestions: [] });
        await writeEvent(applicationId, "resolve", "Security code received");
        return row.verificationCode;
      }
    }
    await setApp(applicationId, { pendingQuestions: [] });
    return null;
  };
}

/** `person`: the board already asked for a person on this application (lib/queue.ts withPerson, the job's `person`). */
export async function runApplication(applicationId: string, options: { person?: boolean } = {}) {
  try {
    await execute(applicationId, options);
  } catch (error) {
    if (error instanceof CancelledError) return;
    throw error;
  }
}

// Screenshots as JPEG: a full-page PNG of a confirmation page was 0.9 MB (16 Oct QA); text stays readable at this quality.
const SHOT = { type: "jpeg" as const, quality: 72 };

/**
 * What the job board showed after Submit, as proof of the confirmation (owner, 16 Oct: some companies send no email, so
 * this is the only record). Taken after the application is recorded as sent; never blocks or undoes that.
 */
async function captureConfirmation(page: Awaited<ReturnType<typeof openBrowser>>["page"], applicationId: string, attempt: number, userId: string) {
  if (page.isClosed()) return;
  try {
    const shot = await page.screenshot({ ...SHOT, fullPage: true, timeout: 10000 });
    const key = `screenshots/${applicationId}/sent-${attempt}.jpg`;
    await storage.put(key, new Uint8Array(shot), "image/jpeg", userId);
    await writeEvent(applicationId, "screenshot", key);
  } catch {
    /* the page closed after confirming; the confirmation text is already recorded */
  }
}

// Handoff: how long the board's Success stays on screen before the window closes itself, and the event that marks a
// window opened again after the user closed it before Submit.
const HANDOFF_SUCCESS_SHOWN_MS = 3000;
const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const WINDOW_REOPENED = "The window was closed before Submit, so it opened again";
// A CAPTCHA the board refused (CaptchaRejectedError): the run starts again from the form with a new one, this many times
// in a row before it fails. Not counted as failed attempts: nothing was sent.
const CAPTCHA_RERUN = "The CAPTCHA was not accepted, so the form is being filled again from the start";
const CAPTCHA_RERUNS = 3;
// A value the live form's options did not take, guessed from those options (guess.ts) and the form filled again.
const GUESS_RETRY = "Filled again with a best guess from the form's own options for";

/** What the page looked like when a run failed, so "why" is an answer and not a guess. Never blocks the failure path. */
async function captureFailure(session: Awaited<ReturnType<typeof openBrowser>> | null, applicationId: string, attempt: number, userId: string, error?: unknown) {
  const page = session?.page;
  if (!page || page.isClosed()) {
    // The window was closed first: the page as the board's refusal showed it, when the adapter kept one (Keka).
    const kept = error instanceof RefusedError ? error.screenshot : undefined;
    if (!kept) return;
    const key = `screenshots/${applicationId}/fail-${attempt}.jpg`;
    await storage.put(key, new Uint8Array(kept), "image/jpeg", userId).catch(() => undefined);
    await writeEvent(applicationId, "screenshot", key).catch(() => undefined);
    return;
  }
  try {
    const shot = await page.screenshot({ ...SHOT, fullPage: true, timeout: 10000 });
    const key = `screenshots/${applicationId}/fail-${attempt}.jpg`;
    await storage.put(key, new Uint8Array(shot), "image/jpeg", userId);
    await writeEvent(applicationId, "screenshot", key);
    // Only lines that look like messages from the site, never form values.
    const lines = (await page.locator("body").innerText({ timeout: 5000 })).split(String.fromCharCode(10)).map((line) => line.trim());
    const notes = lines.filter((line) => line.length < 160 && /error|required|invalid|spam|captcha|try again|something went wrong|not found|unable/i.test(line)).slice(0, 6);
    if (notes.length > 0) await writeEvent(applicationId, "diagnostic", `Page said: ${notes.join(" | ")}`.slice(0, 400));
  } catch {
    /* the page is gone; the error message already says what happened */
  }
}

async function execute(applicationId: string, options: { person?: boolean }) {
  const application = await db.application.findUnique({ where: { id: applicationId } });
  if (!application) throw new Error("Application not found");
  if (["submitted", "blocked", "cancelled"].includes(application.status)) return;

  const [job, profile, answers] = await Promise.all([
    db.job.findUnique({ where: { id: application.jobId }, include: { company: { select: { slug: true, name: true } } } }),
    db.profile.findUnique({ where: { userId: application.userId } }),
    db.answer.findMany({ where: { userId: application.userId } }),
  ]);
  if (!job || !profile) {
    await block(applicationId, "profile_required", "Profile or job is missing");
    return;
  }
  // A board switched off in APPLY_BOARDS never runs, even for an application queued or answered before it was switched off.
  if (!boardSupported(job.source)) {
    await block(applicationId, "board_not_supported", `Applying on ${job.source} is switched off for now`);
    return;
  }

  const rules = loadRules();

  // A job on a site the user signed in to (Naukri, K4): the site's own Apply, one question at a time, in their window.
  // A mock job on the mock Naukri page (K4b) runs the same way, with no account and no window of the user's.
  if (isSignedInApplySite(job.source)) {
    await executeOnSite({ application, job, profile, answers, site: job.source, mock: false });
    return;
  }
  const mockSite = job.source === "mock" ? mockSiteOf(job.applyUrl) : null;
  if (mockSite) {
    await executeOnSite({ application, job, profile, answers, site: mockSite, mock: true });
    return;
  }

  // The reaper treats a running application whose heartbeat stops as belonging to a dead worker.
  // It also notices a cancel: no row updated means the user cancelled, and the run stops writing progress (below).
  let cancelSeen = false;
  const touch = () =>
    db.application
      .updateMany({ where: { id: applicationId, status: { not: "cancelled" } }, data: { heartbeatAt: new Date() } })
      .then((result) => {
        if (result.count === 0) cancelSeen = true;
      })
      .catch(() => undefined);
  // A cancel between steps stops the run at the next one (e2e finding 2, 18 Nov: a cancelled run kept opening the form,
  // reading it and drafting essays for 34 s before setApp(filling) refused). Checked after every slow step.
  const stopIfCancelled = async () => {
    if (!cancelSeen) {
      const row = await db.application.findUnique({ where: { id: applicationId }, select: { status: true } });
      cancelSeen = !row || row.status === "cancelled";
    }
    if (cancelSeen) throw new CancelledError();
  };

  const adapter = pickAdapter(job.applyUrl, job.source);
  const formUrl = adapter.formUrl?.({ applyUrl: job.applyUrl, externalId: job.externalId, companySlug: job.company.slug }) ?? job.applyUrl;
  if (!formUrlAllowed(formUrl, adapter.source)) {
    await block(applicationId, "unsafe_form_url", `Refused to open ${new URL(formUrl, "http://invalid").host} for a ${adapter.source} job`);
    return;
  }
  const started = await check("start", { applicationId, profileExists: true, isTest: profile.isTest, adapterSource: adapter.source, profileEmail: profile.email });
  if (!started.ok) {
    await setApp(applicationId, { status: "blocked", error: started.rule });
    return;
  }
  if (profile.isTest && adapter.source !== "mock") {
    await block(applicationId, "test_profile_mock_only", "Test profiles can only apply on the mock form");
    return;
  }
  // An attempt, and "Reading the form", only once the guards above let the run go: a URL refused on the spot is not an
  // attempt (1 Nov verification, finding 17). Until here the application stays queued; the reaper keys on heartbeatAt.
  const attempt = application.attempt + 1;
  await setApp(applicationId, { attempt, status: "inspecting" });
  // A missing resume file cannot be fixed by trying again: say so before any browser opens (16 Oct QA: it was found
  // only after the form was filled, and the run was retried).
  // An empty file counts as missing: Greenhouse waits forever on a 0-byte upload (18 Oct: 7 runs of one user, each
  // tried twice, all stopped at "upload did not finish").
  const resumeFile = await storage.get(profile.resumeKey);
  if (!resumeFile || resumeFile.bytes.length === 0) {
    const message = "Resume file is missing or empty. Upload it again from Account, then retry.";
    await writeEvent(applicationId, "error", message);
    await setApp(applicationId, { status: "failed", error: message, attempt: application.attempt });
    return;
  }

  await touch();
  const heartbeat = setInterval(() => void touch(), 30_000);
  let session: Awaited<ReturnType<typeof openBrowser>> | null = null;
  // Held in an object because it is assigned from inside a closure.
  // The resume's temp file, and the cover letters' (letter.ts): each deleted in `finally`.
  const upload: { cleanup: (() => Promise<void>) | null; more: Array<() => Promise<void>> } = { cleanup: null, more: [] };
  const jobInfo = { company: job.company.name, title: job.title, location: job.location, country: job.country, description: job.description };
  const resolveLog = async (message: string, data?: Record<string, unknown>) => {
    // The answer pass reports each of its steps here, so a cancel stops the pass at its next step and nothing is added
    // to the story after "Cancelled by you" (second verify, 18 Nov: an essay was still drafted and four events written
    // 6-9 s after a cancel, because only the heartbeat set the flag). resolveForm's own catch blocks log again, and that
    // second call throws too, so the CancelledError always reaches the run.
    await stopIfCancelled();
    await writeEvent(applicationId, "resolve", message, undefined, data as Prisma.InputJsonValue | undefined);
  };
  // A saved answer only proves a loop when the user gave it in reply to THIS application's own prompt and the form
  // still refuses it. An older answer (the same question on another company's form, with other options, such as
  // "How did you hear about this job?") is simply asked again with this form's options; the new answer replaces it.
  // A question the user already answered for this application that is still pending: the answer did not fit the form.
  // It is asked again with the form's own choices (until the user has answered it MAX_ANSWERS times); only then does the run give up, so a
  // wording mismatch costs one more tap instead of the application (6 runs failed this way in the week to 10 Oct).
  // Answered by the user on this application this many times (since the last Retry) and still not usable: give up.
  const MAX_ANSWERS = 2;
  // Counts the user's own answers to that question here ("answer" events carry the question keys), not every ask: asks
  // for other questions, or from an earlier attempt, are no sign that this answer does not fit (21 Oct: fonio and Colonist
  // failed on their first real answer after asks from 17 Oct and asks for other questions were counted).
  const repeatedQuestion = async (pending: PendingQuestion[]) => {
    const lastRetry = await db.applicationEvent.findFirst({ where: { applicationId, type: "retry", message: { startsWith: "Retried by you" } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    const answered = await db.applicationEvent.findMany({ where: { applicationId, type: "answer", ...(lastRetry ? { createdAt: { gt: lastRetry.createdAt } } : {}) }, select: { data: true } });
    const times = (key: string) => answered.filter((event) => ((event.data as { keys?: unknown } | null)?.keys as unknown[] | undefined)?.includes(key)).length;
    return pending.find((question) => times(question.key) >= MAX_ANSWERS);
  };
  // Greenhouse and the other boards: the form opens while its published questions are worked out (about 5 s a run,
  // 18 Oct). If a question needs the user, that browser is closed before the run stops, never held open while waiting.
  // A handoff board opens its window only once the answers are ready, so nothing is opened early for it.
  // The browser is open for inspect, fill and submit only (T100): when the job's questions are already on its row they
  // are answered first, with no browser open, and the form opens after; only questions still to be fetched overlap it.
  // Handoff boards (lib/queue.ts HANDOFF_BOARDS) open their window once the form is ready, since a challenge there goes to
  // the person in that window (adapters/ashby.ts waitForUserSubmit); the worker presses Submit itself on every board.
  const handoff = HANDOFF_BOARDS.includes(adapter.source);
  const early = !handoff && !questionsCached(job) ? openBrowser(formUrl, application.userId, { handoff: false, window: adapter.window }) : null;
  let submitting = false;
  // Set by the adapter right before Submit is pressed (outcome.ts): from then on a failure is never retried automatically.
  let attempted = false;
  // The submit was confirmed and recorded: nothing after it changes the status.
  let confirmedSent = false;
  // From here the application may have been sent: no automatic retry (outcome.ts). Kept on the record so a later Retry
  // (a cancel after this point) knows it too (lifecycle.ts).
  const markAttempted = async () => {
    if (attempted) return;
    attempted = true;
    await writeEvent(applicationId, SUBMIT_ATTEMPT, "Submit is being pressed: from here the application may have been sent").catch(() => undefined);
  };
  let stopWatchingSubmit: (() => void) | undefined;
  early?.catch(() => undefined);
  try {
    // Ask before opening the form (T56): when the board publishes the form's questions, run the same answering chain on
    // them first; anything genuinely missing is asked now, with no browser open and no half-filled form. Essays the run
    // will draft do not count as missing. If the questions cannot be read, the run asks mid-form as before.
    const known = await jobQuestions(job);
    await stopIfCancelled();
    if (known && known.length > 0) {
      const before = await resolveForm({ userId: application.userId, source: adapter.source, fields: known, profile, answers, job: jobInfo, draftEssays: false, log: async (message, data) => resolveLog(`Before opening the form: ${message}`, data) });
      await stopIfCancelled();
      if (before.missing.length > 0) {
        const repeatedEarly = await repeatedQuestion(before.missing);
        if (repeatedEarly) {
          const message = `You answered ${MAX_ANSWERS} times, but your answer for "${repeatedEarly.label.slice(0, 80)}" still does not match this form's options`;
          await writeEvent(applicationId, "error", message);
          await setApp(applicationId, { status: "failed", error: message, attempt: application.attempt });
          return;
        }
        await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: before.missing as Prisma.InputJsonValue });
        await writeEvent(applicationId, "ask_user", `Need ${before.missing.length} answers before opening the form`);
        if (early) session = await early.catch(() => null); // closed in finally
        void notifyNeedsInput(applicationId, "answers");
        return;
      }
      await writeEvent(applicationId, "resolve", "Every question on the form can be answered; opening it");
    }
    session = early ? await early : await openBrowser(formUrl, application.userId, { handoff, window: adapter.window });
    await stopIfCancelled();
    // A handoff window is the person's from the moment it opens: a Submit pressed before the agent is ready still counts.
    if (handoff) stopWatchingSubmit = adapter.watchSubmit?.(session.page, () => void markAttempted());
    // Boards that need an employer account (Phase V): sign in, or create the account, before the form is read.
    if (adapter.prepare) {
      const owner = await db.user.findUnique({ where: { id: application.userId }, select: { email: true } });
      await adapter.prepare(session.page, {
        userId: application.userId,
        email: owner?.email ?? "",
        company: job.company.name,
        requestCode: codeRequester(applicationId),
        announceHandoff: async (message) => {
          await writeEvent(applicationId, "ask_user", message);
          void sendPush(application.userId, { title: "Wingman needs you at your computer", body: message, url: `/applications/${applicationId}`, tag: `handoff-${applicationId}` }).catch(() => undefined);
        },
        log: async (type, message) => {
          await writeEvent(applicationId, type, message);
        },
        history: { experience: profile.experience, education: profile.education },
      });
      await stopIfCancelled();
    }
    const fields = await adapter.inspect(session.page);
    await stopIfCancelled();
    await writeEvent(applicationId, "inspect", `Found ${fields.length} fields`);
    const { resolved } = await resolveForm({ userId: application.userId, source: adapter.source, fields, profile, answers, job: jobInfo, draftEssays: true, log: resolveLog });
    await stopIfCancelled();
    await writeEvent(applicationId, "resolve", `Resolved ${resolved.values.length}, pending ${resolved.pending.length}`);
    const repeated = await repeatedQuestion(resolved.pending);
    if (repeated) {
      const message = `You answered ${MAX_ANSWERS} times, but your answer for "${repeated.label.slice(0, 80)}" still does not match this form's options`;
      await writeEvent(applicationId, "error", message);
      await setApp(applicationId, { status: "failed", error: message, attempt: application.attempt });
      return;
    }
    if (resolved.pending.length > 0) {
      await setApp(applicationId, {
        status: "needs_input",
        // Pausing for the user is not a failed attempt.
        attempt: application.attempt,
        pendingQuestions: resolved.pending as Prisma.InputJsonValue,
      });
      await writeEvent(applicationId, "ask_user", `Need ${resolved.pending.length} answers`);
      void notifyNeedsInput(applicationId, "answers");
      return;
    }

    await setApp(applicationId, { status: "filling" });
    const textValues = resolved.values.filter((value) => value.type !== "file");
    // The resume is the file field that is not a cover letter: with both on a form, the first file field was taken as
    // the resume, whichever it was (20 Nov).
    const resume = resolved.values.find((value) => value.type === "file" && !isLetterFile(value));
    // A cover letter asked for as a file: the letter's text (the user's own or an AI draft) as a PDF, in its own field.
    // Only on boards whose upload goes by the field (attachesBySelector); the others' upload knows the resume input only.
    const attachLetters = async (values: ResolvedValue[]) => {
      const done: FilledField[] = [];
      for (const value of values.filter(isLetterFile)) {
        if (adapter.uploadFile && !adapter.attachesBySelector) {
          await writeEvent(applicationId, "error", `Could not attach "${value.label.slice(0, 60)}": this board's form takes only the resume file`);
          continue;
        }
        const file = { ...value, fileName: LETTER_FILE };
        const bytes = letterPdf(value.value);
        upload.more.push(adapter.uploadFile ? await adapter.uploadFile(session!.page, file, bytes) : await uploadResume(session!.page, file, bytes));
        done.push({ key: value.key, label: value.label, value: value.value, source: value.source, selector: value.selector });
      }
      return done;
    };
    const uploadNow = async () => {
      if (!resume) return;
      // Read once, at the start of the run (resumeFile), and checked there to be neither missing nor empty.
      const stored = resumeFile;
      upload.cleanup = adapter.uploadFile
        ? await adapter.uploadFile(session!.page, resume, stored.bytes)
        : await uploadResume(session!.page, resume, stored.bytes);
    };
    // Some ATSs read the resume on upload and fill fields from it; uploading first lets our own values win.
    if (adapter.uploadFirst) await uploadNow();
    const filled: FilledField[] = await adapter.fill(session.page, textValues);
    if (!adapter.uploadFirst) await uploadNow();
    if (resume) {
      filled.push({
        key: resume.key,
        label: resume.label,
        value: resume.fileName ?? "resume.pdf",
        source: resume.source,
        selector: resume.selector,
      });
    }
    filled.push(...(await attachLetters(resolved.values)));
    // Multi-page forms (adapter.nextStep, M7): each further page's questions are answered by the same chain as the first
    // page, asked when nothing answers them (the run stops here, as above), and filled. A few pages at most.
    const allValues = [...resolved.values];
    for (let step = 0; adapter.nextStep && step < 10; step += 1) {
      const more = await adapter.nextStep(session.page);
      if (!more || more.length === 0) break;
      await writeEvent(applicationId, "inspect", `Next page: found ${more.length} fields`);
      const { resolved: next } = await resolveForm({ userId: application.userId, source: adapter.source, fields: more, profile, answers, job: jobInfo, draftEssays: true, log: resolveLog });
      await writeEvent(applicationId, "resolve", `Next page: resolved ${next.values.length}, pending ${next.pending.length}`);
      const repeatedNext = await repeatedQuestion(next.pending);
      if (repeatedNext) {
        const message = `You answered ${MAX_ANSWERS} times, but your answer for "${repeatedNext.label.slice(0, 80)}" still does not match this form's options`;
        await writeEvent(applicationId, "error", message);
        await setApp(applicationId, { status: "failed", error: message, attempt: application.attempt });
        return;
      }
      if (next.pending.length > 0) {
        await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: next.pending as Prisma.InputJsonValue });
        await writeEvent(applicationId, "ask_user", `Need ${next.pending.length} answers (next page)`);
        void notifyNeedsInput(applicationId, "answers");
        return;
      }
      // A resume asked for on a later page (Workday's My Experience, Phase V): uploaded first, as on the first page, when
      // the first page had none.
      const laterResume = !resume && !upload.cleanup ? next.values.find((value) => value.type === "file" && !isLetterFile(value)) : undefined;
      if (laterResume) {
        upload.cleanup = adapter.uploadFile ? await adapter.uploadFile(session.page, laterResume, resumeFile.bytes) : await uploadResume(session.page, laterResume, resumeFile.bytes);
        filled.push({ key: laterResume.key, label: laterResume.label, value: laterResume.fileName ?? "resume.pdf", source: laterResume.source, selector: laterResume.selector });
      }
      filled.push(...(await adapter.fill(session.page, next.values.filter((value) => value.type !== "file"))));
      filled.push(...(await attachLetters(next.values)));
      allValues.push(...next.values);
    }
    // Keep why each value was chosen (a reused answer's original question) with the field and its event.
    const basisBySelector = new Map(allValues.map((value) => [value.selector, value.basis]));
    for (const field of filled) field.basis = basisBySelector.get(field.selector);
    // One write for every filled field: one at a time cost ~0.4 s each from the worker to the database (18 Oct).
    await db.applicationEvent.createMany({
      data: filled.map((field) => ({
        applicationId,
        type: "fill",
        message: `Filled ${field.key}`,
        data: { key: field.key, source: field.source, selector: field.selector, ...(field.basis ? { basis: field.basis } : {}) } as Prisma.InputJsonValue,
      })),
    });

    // The whole page: a Workday Review lists every section (work experience, education), not only what fits on screen.
    const shotPage = session.page;
    const screenshot = await shotPage.screenshot({ ...SHOT, fullPage: true, timeout: 10000 }).catch(() => shotPage.screenshot(SHOT));
    const screenshotKey = `screenshots/${applicationId}/${attempt}.jpg`;
    await storage.put(screenshotKey, new Uint8Array(screenshot), "image/jpeg", application.userId);
    await Promise.all([setApp(applicationId, { screenshotKey }), writeEvent(applicationId, "screenshot", screenshotKey)]);

    const page = session.page;
    const submitStep = async () => {
      // The cancel check and the submit rule check both happen after any wait, right before Submit.
      await setApp(applicationId, { status: "filling" });
      const submitCheck = await check("submit", {
        applicationId,
        isTest: profile.isTest,
        adapterSource: adapter.source,
        profileEmail: profile.email,
      });
      if (!submitCheck.ok) {
        await setApp(applicationId, { status: "blocked", error: submitCheck.rule, fields: filled as Prisma.InputJsonValue });
        return null;
      }
      submitting = true;
      return adapter.submit(page, {
        requestCode: codeRequester(applicationId),
        handoff,
        person: options.person,
        announceHandoff: async (message) => {
          await writeEvent(applicationId, "ask_user", message);
          void sendPush(application.userId, { title: `${jobInfo.company}: ready to send`, body: `Press Submit in the Chrome window to send your ${jobInfo.title} application.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` });
        },
        cancelled: async () => (await db.application.findUnique({ where: { id: applicationId }, select: { status: true } }))?.status === "cancelled",
        diagnosticsTag: applicationId.slice(-6),
        markAttempted,
      });
    };
    // The per-user submit lock serialises emailed security codes (Greenhouse). A handoff run never takes it: its window can
    // wait minutes for the person, and must not hold back the same user's other applications (21 Oct: Raghav's Greenhouse
    // jobs waited behind his open Ashby windows).
    const result = handoff
      ? await submitStep()
      : await withSubmitLock(
          application.userId,
          applicationId,
          {
            onWait: async () => {
              await writeEvent(applicationId, "resolve", "Waiting for another application's security code to finish first");
            },
            shouldStop: async () => (await db.application.findUnique({ where: { id: applicationId }, select: { status: true } }))?.status === "cancelled",
          },
          submitStep,
        );
    if (!result) return;
    if (!result.confirmed) throw new MaybeSentError("Submit was pressed but the board did not confirm it. Check your email before applying again.");
    await recordAfterSubmit(applicationId, {
      status: "submitted",
      submittedAt: new Date(),
      fields: filled as Prisma.InputJsonValue,
      pendingQuestions: [],
      error: null,
    });
    confirmedSent = true;
    await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${result.evidence}`.slice(0, 300));
    // A share link's application (Phase U7): its funnel's last step. Never throws.
    void trackSubmitted(applicationId);
    // The big moment reaches the user even with the app closed (in the app, components/sent-celebration.tsx shows it).
    void sendPush(application.userId, { title: `Sent to ${jobInfo.company}`, body: `Your agent sent your ${jobInfo.title} application.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` }).catch(() => undefined);
    const shown = livePage(page) ?? page;
    await captureConfirmation(shown, applicationId, attempt, application.userId);
    // The user sees Ashby's Success before the window closes by itself, so there is no window for them to close.
    if (handoff) await shown.waitForTimeout(HANDOFF_SUCCESS_SHOWN_MS).catch(() => undefined);
  } catch (error) {
    if (error instanceof CancelledError) throw error;
    if (error instanceof LockStopped) throw new CancelledError();
    // Recorded as sent with a confirmation: nothing that fails afterwards (a screenshot, an event) changes that.
    if (confirmedSent) {
      // The error's type only: a database error's message can echo the values it tried to write.
      console.error(`apply ${applicationId}: after the confirmed submit: ${error instanceof Error ? error.name : "error"}`);
      return;
    }
    // The person pressed Submit before the agent was ready (the fill or the wait then trips on a page that has moved on):
    // the board's own success state on the page still proves it was sent.
    if (handoff && attempted && session) {
      const live = livePage(session.page);
      const evidence = live ? await adapter.confirmation?.(live).catch(() => null) : null;
      if (evidence) {
        await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), pendingQuestions: [], error: null });
        await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${evidence} after you pressed Submit`.slice(0, 300));
        void trackSubmitted(applicationId);
        return;
      }
    }
    // Phase V: the employer wants the user to verify their email before the account can be used. Nothing was sent; the
    // card's Done (answers route, EMPLOYER_VERIFIED_KEY) runs the application again, which signs in.
    if (error instanceof AccountVerificationError && !attempted) {
      await setApp(applicationId, {
        status: "needs_input",
        attempt: application.attempt,
        pendingQuestions: [{ key: EMPLOYER_VERIFIED_KEY, label: error.message, type: "select", options: ["Done"], required: true }] as Prisma.InputJsonValue,
      });
      await writeEvent(applicationId, "ask_user", `Verify your email for ${error.company}`);
      void notifyNeedsInput(applicationId, "answers");
      return;
    }
    if (error instanceof CaptchaRejectedError) {
      const retries = await db.applicationEvent.findMany({ where: { applicationId, type: "retry" }, orderBy: { createdAt: "desc" }, select: { message: true } });
      const reruns = rerunsInRow(retries.map((event) => event.message), CAPTCHA_RERUN);
      if (reruns < CAPTCHA_RERUNS) {
        await captureFailure(session, applicationId, attempt, application.userId, error);
        // Closed first, so the next run's window is the only one open for this form.
        await session?.close();
        await writeEvent(applicationId, "retry", `${CAPTCHA_RERUN} (${reruns + 1} of ${CAPTCHA_RERUNS}).`);
        await setApp(applicationId, { status: "queued", attempt: application.attempt, error: null });
        await enqueueApply(applicationId, 3);
        return;
      }
    }
    // Guess and send (guess.ts, 4 Nov, owner): the value did not fit the live form's options (Greenhouse's Discipline
    // list, a location search), so the closest of those options is guessed, saved as a guess and the form filled again
    // from the start; once per question, then it is asked as before.
    // A search box that found nothing for the value ("Country (nothing matched ...)", no options to pick from) is guessed
    // too, as the word to search for (4 Nov: four Greenhouse forms stopped on a Country search).
    const searchedNothing = error instanceof NeedsAnswerError && / \(nothing matched .*\)$/.test(error.question.label);
    if (error instanceof NeedsAnswerError && !attempted && (error.question.options?.length || searchedNothing)) {
      const question = error.question;
      const tried = await db.applicationEvent.count({ where: { applicationId, type: "retry", message: { startsWith: `${GUESS_RETRY} "${question.label.slice(0, 80)}"` } } });
      const asked = question.label.replace(/ \(nothing matched .*\)$/, "");
      const field = { selector: "", label: searchedNothing ? `${asked} (a search box: give the one word or place name to search for)` : asked, type: question.type, required: true, options: question.options };
      // A standing permission (accept acknowledgements, make employer accounts) is the user's to give: asked, never guessed.
      const permission = question.key === ACKNOWLEDGEMENT_KEY || question.key === EMPLOYER_ACCOUNTS_KEY;
      const guess = tried === 0 && !permission && guessable(field) ? (await guessAnswers({ fields: [field], profile, answers, job: jobInfo }).catch(() => null))?.get(field.label) : undefined;
      if (guess) {
        await upsert(application.userId, { key: question.key, question: question.label, answer: guess.answer, source: "guessed" });
        await writeEvent(applicationId, "retry", `${GUESS_RETRY} "${question.label.slice(0, 80)}": ${guess.answer.slice(0, 80)} (${guess.basis.slice(0, 120)})`);
        await session?.close();
        await setApp(applicationId, { status: "queued", attempt: application.attempt, error: null });
        await enqueueApply(applicationId, 3);
        return;
      }
    }
    if (error instanceof NeedsAnswerError && !attempted) {
      // A saved answer no longer fits this form: ask again with the live options (the new answer replaces the old one).
      await setApp(applicationId, {
        status: "needs_input",
        attempt: application.attempt,
        pendingQuestions: [error.question] as Prisma.InputJsonValue,
      });
      await writeEvent(applicationId, "ask_user", `Saved answer did not fit "${error.question.label.slice(0, 60)}"`);
      void notifyNeedsInput(applicationId, "answers");
      return;
    }
    // Playwright colours its messages for a terminal; the stored error is read on a page (e2e 18 Nov).
    let message = (error instanceof Error ? error.message : "apply failed").replace(ANSI_COLOUR, "");
    let retryable = !(error instanceof NoRetryError);
    // "Closed" is only believed when the company's own board agrees. A page that did not load looks the same.
    if (!attempted && /no longer open/i.test(message)) {
      const state = await listingState(job.source, job.company.slug, job.externalId);
      if (state === "listed") {
        // The board lists the job but its own application page says "not found": the company takes applications on its
        // own site (Cursor and PostHog do this). Retrying cannot help.
        message = "This company does not take applications on its job board page. Apply on its own careers site.";
        retryable = false;
      } else if (state === "gone") {
        await db.job.update({ where: { id: job.id }, data: { closedAt: new Date() } }).catch(() => undefined);
      }
    }
    // The board's bot check stopped the worker's own Submit on a worker with no screen, and nothing was sent (24 Oct:
    // Airbound's reCAPTCHA challenge). Never rerun as it was: 24-25 Oct, none of 7 immediate reruns got
    // past it. A person takes it over: the run goes on the queue only a worker with a screen takes, where the form is filled
    // again in a window they can see and they press Submit (adapters/ashby.ts). The attempt is not counted.
    if (error instanceof BotCheckError && !attempted) {
      await captureFailure(session, applicationId, attempt, application.userId, error);
      if (!options.person) {
        // This window is closed before the person's run can open another, so only one is ever open for the form.
        await session?.close();
        await writeEvent(applicationId, "ask_user", `${PERSON_HANDOFF}. A Chrome window opens on your computer running Wingman: check the form, press Submit and complete Ashby's check.`);
        await setApp(applicationId, { status: "queued", attempt: application.attempt, error: null });
        await enqueueApply(applicationId, 0, { person: true });
        void sendPush(application.userId, { title: `${jobInfo.company}: Ashby wants you`, body: `Ashby asked to confirm a person is applying for ${jobInfo.title}. Open Wingman on your computer to press Submit.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` });
        return;
      }
      await writeEvent(applicationId, "error", message);
      await setApp(applicationId, { status: "failed", error: message });
      return;
    }
    // The user closed the handoff window before Submit, often by mistake: 21 Oct, after one job's Success the next job's
    // window came to the front where it had been, and the click meant for the finished window closed that form. It opens
    // again once; closed a second time, the user meant to skip it. Neither counts as a failed attempt.
    const reopenedBefore = handoff ? (await db.applicationEvent.count({ where: { applicationId, type: "retry", message: { startsWith: WINDOW_REOPENED } } })) > 0 : false;
    const next = decideAfterError({
      error,
      attempted,
      handoff,
      submitStage: submitting,
      windowGone: Boolean(session && !livePage(session.page)),
      reopenedBefore,
      retryable,
      attempt,
      maxAttempts: rules.max_attempts,
    });
    if (next === "reopen") {
      await writeEvent(applicationId, "retry", `${WINDOW_REOPENED}. Press Submit in it when you are ready.`);
      await setApp(applicationId, { status: "queued", attempt: application.attempt, error: null });
      await enqueueApply(applicationId, 3);
      return;
    }
    if (next === "skip") {
      const skipped = "You closed the window before pressing Submit, twice. Nothing was sent; press Retry when you want to apply.";
      await writeEvent(applicationId, "error", skipped);
      await setApp(applicationId, { status: "failed", error: skipped, attempt: application.attempt });
      return;
    }
    await captureFailure(session, applicationId, attempt, application.userId, error);
    if (next === "pending_verification") {
      // Submit may have gone out and nothing confirms it either way: never retried automatically (a retry could send a
      // second application). The user checks their email and says which it was (lifecycle.ts resolveVerification).
      const uncertain = error instanceof MaybeSentError ? message : `Submit was pressed, then: ${message.slice(0, 160)}. It may have been sent; check your email.`;
      await writeEvent(applicationId, "verify", uncertain);
      await recordAfterSubmit(applicationId, { status: "pending_verification", error: uncertain });
      return;
    }
    if (next === "retry") {
      await writeEvent(applicationId, "retry", message);
      await setApp(applicationId, { status: "queued", error: message });
      // A short pause first: a page that just failed to load or a form that was busy is rarely better a second later;
      // a site that says it is down gets 20 minutes.
      await enqueueApply(applicationId, error instanceof SiteDownError ? 20 * 60 : 20 * attempt);
    } else {
      await writeEvent(applicationId, "error", message);
      await setApp(applicationId, { status: "failed", error: message });
    }
  } finally {
    clearInterval(heartbeat);
    stopWatchingSubmit?.();
    // A browser opened early but never taken (the run stopped before the form) is closed too. The browser is closed
    // before the temp resume is deleted: an open page still holds the file, and on Windows the delete then fails.
    if (!session && early) session = await early.catch(() => null);
    await session?.close();
    await upload.cleanup?.().catch(() => undefined);
    for (const cleanup of upload.more) await cleanup().catch(() => undefined);
  }
}

// Naukri's own Apply (K4, docs/naukri/TDD.md 4.7, 4.8). Its questions come one at a time in a chat drawer that opens only
// after Apply is pressed, so the run answers each from the same chain as every form (resolveForm: the bank, matched,
// derived, guessed; never a guess where the rules forbid one) and asks the user for anything left, closing the window
// first. Nothing is sent while a question is open: Naukri applies when the last answer is saved, and says so in its
// own apply service's reply to its own page (sites/naukriChat.ts readApplyReply).
const SITE_LABEL: Record<SignedInApplySite, string> = Object.fromEntries(SITES.map((site) => [site, SITE_INFO[site].label])) as Record<SignedInApplySite, string>;

/** This application's own answers from its earlier run (resolveForm.ts earlierAnswersOf), for a rerun to reuse. */
async function earlierOf(applicationId: string) {
  const row = await db.application.findUnique({ where: { id: applicationId }, select: { fields: true } });
  return earlierAnswersOf(row?.fields);
}

type SiteRunInput = {
  application: { id: string; userId: string; attempt: number };
  job: { id: string; title: string; location: string; country: string; description: string; applyUrl: string; externalId: string; applyVia: string | null; company: { name: string } };
  profile: Profile;
  answers: Answer[];
  site: SignedInApplySite;
  /** The mock Naukri page (K4b): this app's own, for test profiles; no account, no caps, no window of the user's. */
  mock: boolean;
};

async function executeOnSite(input: SiteRunInput) {
  const { application, job, profile, site, mock } = input;
  const applicationId = application.id;
  const label = SITE_LABEL[site];
  // The rules see the mock as the mock form, so a test profile passes them only there.
  const source = mock ? "mock" : site;
  // A job the site sends to another board applies through that board's adapter (later: K4c).
  if (job.applyVia) {
    await block(applicationId, "board_not_supported", `This ${label} job applies on ${job.applyVia}, which your agent does not do from ${label} yet`);
    return;
  }
  if (!formUrlAllowed(job.applyUrl, source)) {
    await block(applicationId, "unsafe_form_url", `Refused to open ${new URL(job.applyUrl, "http://invalid").host} for a ${label} job`);
    return;
  }
  const started = await check("start", { applicationId, profileExists: true, isTest: profile.isTest, adapterSource: source, profileEmail: profile.email });
  if (!started.ok) {
    await setApp(applicationId, { status: "blocked", error: started.rule });
    return;
  }
  if (profile.isTest && !mock) {
    await block(applicationId, "test_profile_mock_only", "Test profiles can only apply on the mock form");
    return;
  }
  // The reaper treats a run whose heartbeat stops as a dead worker's, also while it waits for the lock.
  const touch = () => db.application.updateMany({ where: { id: applicationId, status: { not: "cancelled" } }, data: { heartbeatAt: new Date() } }).catch(() => undefined);
  await touch();
  const heartbeat = setInterval(() => void touch(), 30_000);
  try {
    // One run on the site per user at a time, so the pace and the daily cap are read and kept by one run only.
    await withSubmitLock(
      application.userId,
      applicationId,
      {
        onWait: async () => {
          await writeEvent(applicationId, "resolve", `Waiting for your other ${label} application to finish first`);
        },
        shouldStop: async () => (await db.application.findUnique({ where: { id: applicationId }, select: { status: true } }))?.status === "cancelled",
      },
      async () => {
        if (mock) {
          await writeEvent(applicationId, "rule_check", `Mock ${label}: no account, daily applies or pace to keep`, "source_ready_mock");
          await runOnSite(input);
          return;
        }
        const gate = await runGate(application.userId, site);
        if (gate.kind === "block") {
          await block(applicationId, gate.rule, gate.message);
          return;
        }
        if (gate.kind === "wait") {
          // Not an attempt: the run comes back when the site may be used again.
          await writeEvent(applicationId, "resolve", gate.message, gate.rule);
          await enqueueApply(applicationId, gate.seconds);
          return;
        }
        await writeEvent(applicationId, "rule_check", `${label} account connected, within today's applies and the pace between them`, `source_ready_${site}`);
        await runOnSite(input);
      },
    );
  } catch (error) {
    if (error instanceof LockStopped) throw new CancelledError();
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}

async function runOnSite({ application, job, profile, answers, site, mock }: SiteRunInput) {
  const applicationId = application.id;
  const userId = application.userId;
  const label = SITE_LABEL[site];
  const apply = driverOf(site).apply;
  if (!apply && site !== "foundit" && site !== "linkedin") {
    await block(applicationId, "board_not_supported", `Applying on ${label} is not built yet`);
    return;
  }
  const rules = loadRules();
  const pauseHours = sourceRules(site)?.pause_hours_after_challenge ?? 24;
  const attempt = application.attempt + 1;
  await setApp(applicationId, { attempt, status: "inspecting" });
  const jobInfo = { company: job.company.name, title: job.title, location: job.location, country: job.country, description: job.description };
  const resolveLog = async (message: string, data?: Record<string, unknown>) => {
    await writeEvent(applicationId, "resolve", message, undefined, data as Prisma.InputJsonValue | undefined);
  };
  // The site stopped the run (signed out, a check, a refusal): the account pauses for every run, and the user hears.
  const stopSite = async (stop: "needs_signin" | "challenge" | "refused" | "error", detail: string) => {
    if (stop === "error") return new Error(`${label}'s page did not load: ${detail}`);
    if (!mock) await markStopped(userId, site, stop, pauseHours).catch(() => undefined);
    const message =
      stop === "needs_signin"
        ? `${label} signed you out. Sign in to ${label} again from Account, then retry. Nothing was sent.`
        : stop === "challenge"
          ? `${label} asked for a check (a CAPTCHA), so your agent paused ${label} for ${pauseHours} hours. Nothing was sent.`
          : `${label} turned automated use away for now, so your agent paused ${label} for ${pauseHours} hours. Nothing was sent.`;
    if (!mock) void sendPush(userId, { title: `${label} paused`, body: message, url: "/account", tag: `source-${site}` }).catch(() => undefined);
    await writeEvent(applicationId, "diagnostic", `${label}: ${detail}`.slice(0, 300));
    return new NotSentError(message);
  };

  // Foundit applies only by its own requests (F5, docs/foundit/TDD.md 13.7): there is no window path for it yet.
  if (site === "foundit") {
    await runFounditDirect({ application, job, profile, answers, site, mock }, jobInfo, resolveLog, stopSite, rules.max_attempts);
    return;
  }
  // LinkedIn's Easy Apply, only by its own requests too (L2, docs/linkedin/TDD.md 4.3).
  if (site === "linkedin") {
    await runLinkedinDirect({ application, job, profile, answers, site, mock }, jobInfo, resolveLog, stopSite, rules.max_attempts);
    return;
  }
  if (!apply) return;

  // Naukri's own requests, with no browser, where switched on (docs/naukri/TDD.md 13.19): it decides the run, or hands it
  // to the window below whenever it is not sure.
  if (site === "naukri" && naukriDirectOn() && (await runNaukriDirect({ application, job, profile, answers, site, mock }, jobInfo, resolveLog, apply.maxQuestions))) return;
  // Hirist's own requests, the same way (docs/hirist/TDD.md 13.4; HIRIST_DIRECT_APPLY=1).
  if (site === "hirist" && hiristDirectOn() && (await runHiristDirect({ application, job, profile, answers, site, mock }, jobInfo, resolveLog, apply.maxQuestions, stopSite))) return;

  let session: Awaited<ReturnType<typeof openBrowser>> | null = null;
  let watch: SiteWatch | null = null;
  let confirmedSent = false;
  // The last thing pressed could have sent it: Apply itself, or a saved answer (the drawer's last one makes the page
  // apply). False while a question is open on screen, where nothing is sent.
  let maySent = false;
  const filled: FilledField[] = [];
  try {
    session = await openBrowser(job.applyUrl, userId, mock ? { handoff: false } : { site, persist: false });
    const page = session.page;
    const read = await apply.readJobPage(page);
    if (read.kind === "stop") throw await stopSite(read.stop, read.detail);
    if (read.state === "already_applied") {
      // After a press of ours on an earlier run, Naukri recorded it (the drawer's last answer, or Apply itself): sent.
      const pressedBefore = await db.applicationEvent.count({ where: { applicationId, type: SUBMIT_ATTEMPT } });
      if (pressedBefore > 0) {
        await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), pendingQuestions: [], error: null });
        confirmedSent = true;
        await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${label} shows this job as applied after your agent's earlier press`);
        void trackSubmitted(applicationId);
        await captureConfirmation(page, applicationId, attempt, userId);
        return;
      }
      await block(applicationId, "already_applied_on_site", `You had already applied to this job on ${label} yourself`);
      return;
    }
    if (read.state === "expired") {
      await db.job.update({ where: { id: job.id }, data: { closedAt: new Date() } }).catch(() => undefined);
      throw new NoRetryError(`This job is no longer open on ${label}`);
    }
    if (read.state === "company_site") throw new NoRetryError(`${label} sends this job's applications to the company's own site. Apply there.`);
    if (read.state === "interest_only") throw new NoRetryError(`This ${label} job takes walk-ins ("I am interested"), not applications`);
    if (read.state !== "apply") throw new Error(`${label}'s job page showed no Apply button`);

    // The press may send it (a job with no questions applies at once): the submit rules first.
    const submitCheck = await check("submit", { applicationId, isTest: profile.isTest, adapterSource: mock ? "mock" : site, profileEmail: profile.email });
    if (!submitCheck.ok) {
      await setApp(applicationId, { status: "blocked", error: submitCheck.rule });
      return;
    }
    await setApp(applicationId, { status: "filling" });
    watch = apply.newWatch(page, job.externalId);
    await writeEvent(applicationId, SUBMIT_ATTEMPT, `Apply is being pressed on ${label}: from here the application may have been sent`);
    maySent = true;
    const earlier = await earlierOf(applicationId);
    let step: SiteStep = await apply.pressApply(page, watch);
    let asked = 0;
    while (step.kind === "question") {
      maySent = false;
      asked += 1;
      if (asked > apply.maxQuestions) throw new NotSentError(`${label} asked more than ${apply.maxQuestions} questions; nothing was sent`);
      if (asked === 1) await writeEvent(applicationId, "inspect", `${label} opened its questions`);
      const question = step.question;
      const { resolved } = await resolveForm({ userId, source: site, fields: [question.field], profile, answers, job: jobInfo, draftEssays: true, log: resolveLog, earlier });
      const value = resolved.values[0];
      if (!value && !(question.skip && !question.field.required)) {
        // Asked once, with the window closed first (finally): the next run presses Apply again and answers it from the bank.
        // Under the question's own q_<hash> key: the answer bank refuses a label as key, and the user's Save failed (25 Nov).
        const pending = resolved.pending.length > 0 ? resolved.pending : [{ key: customQuestionKey(question.field.label), label: question.field.label, type: question.field.type, options: question.field.options, required: question.field.required }];
        await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: pending as Prisma.InputJsonValue, fields: filled as Prisma.InputJsonValue });
        await writeEvent(applicationId, "ask_user", `${label} asked a question your agent could not answer`);
        void notifyNeedsInput(applicationId, "answers");
        return;
      }
      await setApp(applicationId, { status: "filling" });
      step = await apply.answer(page, watch, step, value ? value.value : null, asked);
      maySent = true;
      if (value) {
        filled.push({ key: value.key, label: value.label, value: value.value, source: value.source, selector: value.selector, basis: value.basis });
        await writeEvent(applicationId, "fill", `Filled ${value.key}`, undefined, { key: value.key, source: value.source, selector: value.selector, ...(value.basis ? { basis: value.basis } : {}) } as Prisma.InputJsonValue);
      }
    }
    if (step.kind === "company_site") throw new NotSentError(`${label} sends this job's applications to the company's own site. Apply there.`);
    if (step.kind === "stopped") throw await stopSite(step.stop, step.detail);
    if (step.kind === "unclear") {
      // Naukri's apply answer can come with no body (25 Nov: 2 of 2 such applies after questions, both applied on
      // Naukri), or not at all (4 Dec: an Apply press that did nothing; a chat that said "Something went wrong"). Its own
      // job page then says whether it recorded the application: "Applied" is the proof it was sent; Apply still offered,
      // twice, a few seconds apart, is the proof it was not, so the run is tried again (NotRecordedError) instead of
      // asking the user to check (4 Dec: 4 of 4 such applies had not been sent).
      let after: Awaited<ReturnType<typeof apply.readJobPage>> | null = null;
      for (const waitMs of [4000, 8000]) {
        await page.waitForTimeout(waitMs);
        await page.goto(job.applyUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
        after = await apply.readJobPage(page).catch(() => null);
        if (!(after?.kind === "state" && after.state === "apply")) break;
      }
      if (after?.kind === "state" && after.state === "already_applied") {
        step = { kind: "sent", evidence: `${label} shows this job as applied (its own answer said nothing)` };
      } else if (after?.kind === "state" && after.state === "apply") {
        await writeEvent(applicationId, "diagnostic", `${label} did not confirm it (${step.detail}); its job page still offers Apply, so it was not recorded`.slice(0, 300));
        throw new NotRecordedError(`${label} did not record the application (${step.detail}): its job page still offers Apply, so nothing was sent.`);
      }
    }
    if (step.kind === "unclear") throw new MaybeSentError(`${label} did not confirm it (${step.detail}). Check ${label}'s "Applied" list or your email before applying again.`);
    if (asked === 0) await writeEvent(applicationId, "inspect", "Found 0 fields");
    await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), fields: filled as Prisma.InputJsonValue, pendingQuestions: [], error: null });
    confirmedSent = true;
    await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${step.evidence}`.slice(0, 300));
    void trackSubmitted(applicationId);
    void sendPush(userId, { title: `Sent to ${jobInfo.company}`, body: `Your agent sent your ${jobInfo.title} application on ${label}.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` }).catch(() => undefined);
    await captureConfirmation(page, applicationId, attempt, userId);
  } catch (error) {
    if (error instanceof CancelledError) throw error;
    if (confirmedSent) {
      console.error(`apply ${applicationId}: after the confirmed submit: ${error instanceof Error ? error.name : "error"}`);
      return;
    }
    // A saved value fits none of the options on screen: a question is open, so nothing was sent; ask with its options.
    if (error instanceof NeedsAnswerError) {
      await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: [error.question] as Prisma.InputJsonValue });
      await writeEvent(applicationId, "ask_user", `Saved answer did not fit "${error.question.label.slice(0, 60)}"`);
      void notifyNeedsInput(applicationId, "answers");
      return;
    }
    const message = error instanceof Error ? error.message : "apply failed";
    await captureFailure(session, applicationId, attempt, userId, error);
    // The site's job page proved nothing was recorded: pressing Apply again cannot send it twice (outcome.ts).
    if (error instanceof NotRecordedError && decideAfterError({ error, attempted: true, handoff: false, submitStage: true, windowGone: false, reopenedBefore: false, retryable: true, attempt, maxAttempts: rules.max_attempts }) === "retry") {
      await writeEvent(applicationId, "retry", message);
      await setApp(applicationId, { status: "queued", error: message });
      await enqueueApply(applicationId, 20 * attempt);
      return;
    }
    if (error instanceof NotSentError || (!maySent && error instanceof NoRetryError)) {
      await writeEvent(applicationId, "error", message);
      await setApp(applicationId, { status: "failed", error: message });
      return;
    }
    if (maySent) {
      const uncertain = error instanceof MaybeSentError ? message : `Apply was pressed on ${label}, then: ${message.slice(0, 160)}. It may have been sent; check ${label}'s "Applied" list.`;
      await writeEvent(applicationId, "verify", uncertain);
      await recordAfterSubmit(applicationId, { status: "pending_verification", error: uncertain });
      return;
    }
    if (attempt < rules.max_attempts) {
      await writeEvent(applicationId, "retry", message);
      await setApp(applicationId, { status: "queued", error: message });
      await enqueueApply(applicationId, 20 * attempt);
      return;
    }
    await writeEvent(applicationId, "error", message);
    await setApp(applicationId, { status: "failed", error: message });
  } finally {
    watch?.stop();
    // The refreshed sign-in goes back only while the account is still connected (a Disconnect mid-run stays done).
    if (!mock && session && livePage(session.page)) {
      const still = await db.siteConnection.findUnique({ where: { userId_site: { userId, site } }, select: { status: true } }).catch(() => null);
      if (still?.status === "connected") await session.saveState().catch(() => false);
    }
    await session?.close();
  }
}

type JobInfo = { company: string; title: string; location: string; country: string; description: string };

/**
 * Naukri's apply as Naukri's own requests, with the user's sealed session through the user's own proxy and no browser
 * (docs/naukri/TDD.md 13.19; NAUKRI_DIRECT_APPLY=1). The same rules as the window's run: check('submit') before the
 * apply is sent, the submit attempt recorded first, every question through resolveForm (guess and send, never a
 * sensitive key drafted), a question nothing answers asked once, and Naukri's JSON reply as the evidence. True when the
 * run is decided here; false to apply in the browser instead (anything unsure: a refresh Naukri did not take, a refusal,
 * a reply not understood, a question kind read only on the page). The window's run after a fallback reads the job page
 * first, so an apply this path may have sent is counted as sent there ("Applied" after our attempt), never sent twice.
 */
async function runNaukriDirect(input: SiteRunInput, jobInfo: JobInfo, resolveLog: (message: string, data?: Record<string, unknown>) => Promise<void>, maxQuestions: number): Promise<boolean> {
  const { application, job, profile, answers, mock } = input;
  const applicationId = application.id;
  const userId = application.userId;
  // Every fallback carries its reason code (data.fallback) for the weekly tally (scripts/naukri-direct-report.ts).
  const fallback = async (code: string, detail: string) => {
    await writeEvent(applicationId, "diagnostic", `Naukri direct: ${detail}; applying in the browser instead`.slice(0, 300), undefined, { path: "naukri_direct", fallback: code } as Prisma.InputJsonValue);
    return false;
  };
  let direct: NaukriDirect;
  try {
    direct = await NaukriDirect.open(userId, mock ? { mockUrl: job.applyUrl } : {});
  } catch (error) {
    return fallback(error instanceof DirectUnsure ? error.code : "no_session", error instanceof Error ? error.message.slice(0, 160) : "no session");
  }
  const filled: FilledField[] = [];
  const earlier = await earlierOf(applicationId);
  const evidence = async (reply: DirectReply, questions: number) =>
    writeEvent(applicationId, "diagnostic", `Naukri direct: ${((Date.now() - direct.started) / 1000).toFixed(1)} s, ${Math.round(direct.bytes() / 1000)} kB through the proxy, ${questions} question(s); Naukri answered ${replyShape(reply)}`.slice(0, 300), undefined, { path: "naukri_direct", ms: Date.now() - direct.started, bytes: direct.bytes(), questions } as Prisma.InputJsonValue);
  try {
    await direct.ensureLiveToken();
    // The apply may be sent by the first request (a job with no questions): the submit rules first, as before a press.
    const submitCheck = await check("submit", { applicationId, isTest: profile.isTest, adapterSource: mock ? "mock" : "naukri", profileEmail: profile.email });
    if (!submitCheck.ok) {
      await setApp(applicationId, { status: "blocked", error: submitCheck.rule });
      return true;
    }
    await setApp(applicationId, { status: "filling" });
    await writeEvent(applicationId, SUBMIT_ATTEMPT, "Naukri's apply is being sent directly (Naukri's own request, no browser): from here the application may have been sent");
    const body = applyBody(job.externalId);
    let reply = await direct.apply(body);
    let read = readApplyReply(reply.status, reply.json, job.externalId);
    let asked = 0;
    // What the apply after the chat carried, for a reply not understood (keys only, never a value).
    let afterChat: { applyData: boolean; customJobs: boolean; firstShape: string } | null = null;
    // The apply sent once more after the chat's step, or with the questionnaire's answers: "already applied" then is
    // this run's own send.
    let pressedAgain = false;
    // This run's chat answers by question (14 Dec, live: the questionnaire after the chat repeats the chat's questions;
    // each was guessed twice, 20 model calls and 4.5 minutes for Bandi, and could differ). The questionnaire reuses them.
    type ChatAnswer = Awaited<ReturnType<typeof resolveForm>>["resolved"]["values"][number];
    const chatAnswers = new Map<string, ChatAnswer>();
    const sameQuestion = (label: string) => label.replace(/\s+/g, " ").trim().toLowerCase().replace(/[\s?.:*]+$/, "");
    /**
     * The employer's questionnaire (jobs[].questionnaire of the first reply), answered as Naukri's questionnaire page
     * sends it: the apply with applyData { <jobId>: { answers } } (naukriChat.ts questionnaireOf). Every answer from
     * resolveForm, as the chat's; Naukri's own record of the user's earlier answer (prefill) over a guess or a default.
     * "sent": reply and read are the answer to it; "asked": the run waits for the user; else why the page must do it.
     */
    const answerQuestionnaire = async (first: unknown): Promise<"sent" | "asked" | string> => {
      const parsed = questionnaireOf(first, job.externalId);
      if (parsed.kind === "none") return "Naukri finishes this apply on its questionnaire page, with no questions in its reply";
      if (parsed.kind === "unsupported") return `its questionnaire has ${parsed.detail}`;
      if (parsed.questions.length > maxQuestions) return `its questionnaire has more than ${maxQuestions} questions`;
      await writeEvent(applicationId, "inspect", `Naukri's questionnaire: ${parsed.questions.length} question(s)`);
      const fromChat = (question: (typeof parsed.questions)[number]) => chatAnswers.get(sameQuestion(question.field.label)) ?? null;
      const fresh = parsed.questions.filter((question) => !fromChat(question));
      const reused = parsed.questions.length - fresh.length;
      if (reused > 0) await writeEvent(applicationId, "resolve", `Answered ${reused} of the questionnaire as in the chat just now`);
      const { resolved } = fresh.length > 0 ? await resolveForm({ userId, source: "naukri", fields: fresh.map((question) => question.field), profile, answers, job: jobInfo, draftEssays: true, log: resolveLog, earlier }) : { resolved: { values: [] as ChatAnswer[], pending: [] as Array<{ key: string; label: string; type: string; options?: string[]; required: boolean }> } };
      const out: Record<string, string | string[]> = {};
      const pending: Array<{ key: string; label: string; type: string; options?: string[]; required: boolean }> = [];
      for (const question of parsed.questions) {
        const chatValue = fromChat(question);
        const value = chatValue ? { ...chatValue, selector: question.field.selector } : (resolved.values.find((entry) => entry.selector === question.field.selector) ?? null);
        const prefill = question.prefill.length > 0 ? (question.multi ? question.prefill.join(", ") : question.prefill[0]) : null;
        const prefillAnswer = prefill ? questionnaireAnswer(question, prefill) : null;
        const ownAnswer = value ? questionnaireAnswer(question, value.value) : null;
        const usePrefill = prefillAnswer !== null && (ownAnswer === null || value?.source === "guessed" || value?.source === "default");
        const answer = usePrefill ? prefillAnswer : ownAnswer;
        if (answer === null) {
          if (question.field.required) pending.push(resolved.pending.find((entry) => entry.label === question.field.label) ?? { key: customQuestionKey(question.field.label), label: question.field.label, type: question.field.type, options: question.field.options, required: true });
          continue;
        }
        out[question.id] = answer;
        const text = Array.isArray(answer) ? answer.map((key) => question.options.find((option) => option.id === key)?.label ?? key).join(", ") : answer;
        const entry = usePrefill || !value
          ? { key: customQuestionKey(question.field.label), label: question.field.label, value: text, source: "user" as const, selector: question.field.selector, basis: "Your earlier answer on Naukri" }
          : { key: value.key, label: value.label, value: text, source: value.source, selector: value.selector, basis: value.basis };
        filled.push(entry);
        await writeEvent(applicationId, "fill", `Filled ${entry.key}`, undefined, { key: entry.key, source: entry.source, selector: entry.selector, ...(entry.basis ? { basis: entry.basis } : {}) } as Prisma.InputJsonValue);
      }
      if (pending.length > 0) {
        await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: pending as Prisma.InputJsonValue, fields: filled as Prisma.InputJsonValue });
        await writeEvent(applicationId, "ask_user", "Naukri's questionnaire asked something your agent could not answer");
        void notifyNeedsInput(applicationId, "answers");
        return "asked";
      }
      asked += parsed.questions.length;
      reply = await direct.apply({ ...body, applyData: { [job.externalId]: { answers: out } } });
      read = readApplyReply(reply.status, reply.json, job.externalId);
      // A typed answer longer than the question allows (code 289; the questionnaire does not say the limit): only those
      // answers, cut to their first sentence and 100, then 50, then 20 characters, and sent again. A refused
      // questionnaire records nothing, so sending it again is safe.
      for (const max of [100, 50, 20]) {
        const tooLong = validationErrorsOf(reply.json).filter((error) => error.code === TOO_LONG_CODE && typeof out[error.field] === "string");
        if (read.kind === "sent" || tooLong.length === 0) break;
        for (const error of tooLong) {
          const shorter = shortAnswer(out[error.field] as string, max);
          out[error.field] = shorter;
          const entry = filled.find((item) => item.selector === `naukri-q-${error.field}`);
          if (entry) entry.value = shorter;
        }
        await writeEvent(applicationId, "diagnostic", `Naukri direct: ${tooLong.length} typed answer(s) too long for Naukri; sent again at ${max} characters at most`);
        reply = await direct.apply({ ...body, applyData: { [job.externalId]: { answers: out } } });
        read = readApplyReply(reply.status, reply.json, job.externalId);
      }
      // Naukri checks the answers (14 Dec, live: jobs[].validationError): its message and each question's kind and
      // answer kind (never an answer) for the next reader fix.
      const refused = (reply.json as { jobs?: Array<{ validationError?: unknown }> } | null)?.jobs?.find((entry) => entry?.validationError !== undefined && entry.validationError !== null)?.validationError;
      if (read.kind !== "sent" && refused !== undefined) {
        const kinds = parsed.questions.map((question) => ({ id: question.id, kind: question.kind, type: question.field.type, options: question.options.length, multi: question.multi, required: question.field.required, answer: Array.isArray(out[question.id]) ? "keys" : out[question.id] === undefined ? "none" : "text" }));
        await writeEvent(applicationId, "diagnostic", `Naukri direct: Naukri refused the questionnaire's answers: ${JSON.stringify(refused).slice(0, 220)}`, undefined, { validationError: JSON.stringify(refused).slice(0, 1000), questions: kinds } as Prisma.InputJsonValue);
      }
      pressedAgain = true;
      return "sent";
    };
    if (read.kind === "questions") {
      const chat = (reply.json as { chatbotResponse?: { currentConversationName?: unknown } }).chatbotResponse;
      let conversation = typeof chat?.currentConversationName === "string" ? chat.currentConversationName : "";
      let restarts = 0;
      if (!conversation) return fallback("no_conversation", `its questions came with no conversation (${replyShape(reply)})`);
      // The employer's own questionnaire (the "recruiter's questions"): the first reply's qup.customJobs goes back as
      // qupData with the chat's applyData, as the page's chat SDK does (Chatbotworkflow, 14 Dec). Sent as {} before, a
      // live apply came back with the questionnaire instead of applying (TDD 13.20).
      const customJobs = (reply.json as { qup?: { customJobs?: unknown } | null }).qup?.customJobs;
      const qupData = customJobs !== undefined && customJobs !== null ? { customJobs } : {};
      const firstShape = shapeOf(reply.json).slice(0, 300);
      const firstJson = reply.json;
      const firstRedirect = (reply.json as { applyRedirectUrl?: unknown }).applyRedirectUrl;
      const firstQuestionnaire = shapeOf((reply.json as { jobs?: Array<{ questionnaire?: unknown }> }).jobs?.[0]?.questionnaire, 0).slice(0, 400);
      let bot: unknown = chat;
      for (;;) {
        const parsed = questionOfReply(bot, asked + 1);
        if (parsed.kind === "unsupported") {
          // The question's shape (keys and the control kinds, no wording or answers) for the next reader fix.
          const kinds = { input: (bot as { input?: { type?: unknown } } | null)?.input?.type ?? null, options: Array.isArray((bot as { options?: unknown } | null)?.options) ? ((bot as { options: Array<{ type?: unknown }> }).options.map((option) => option?.type ?? null)) : null };
          await writeEvent(applicationId, "diagnostic", `Naukri direct: the chat's question was ${shapeOf(bot).slice(0, 200)}`, undefined, kinds as Prisma.InputJsonValue);
          return fallback("chat_kind", `its chat asked something read only on the page (${parsed.detail})`);
        }
        if (parsed.kind === "done") {
          afterChat = { applyData: parsed.applyData !== null, customJobs: "customJobs" in qupData, firstShape };
          // As the page's chat SDK ends it (Chatbotworkflow, read 14 Dec): the chat's applyData with qupData; else, for
          // the qup step, applyData {jobId: {}} with qupData; else the first reply's applyRedirectUrl, which the page
          // opens (the employer's questionnaire, its own page) and sends nothing; else the apply as it was.
          const stepped = parsed.applyData !== null || "customJobs" in qupData;
          if (!stepped && ((typeof firstRedirect === "string" && firstRedirect) || questionnaireOf(firstJson, job.externalId).kind !== "none")) {
            // The page opens its questionnaire page here; its answers go back as that page sends them.
            const done = await answerQuestionnaire(firstJson);
            if (done === "asked") return true;
            if (done !== "sent") {
              await writeEvent(applicationId, "diagnostic", "Naukri direct: after the chat Naukri opens its questionnaire page", undefined, { ...afterChat, questionnaire: firstQuestionnaire } as Prisma.InputJsonValue);
              return fallback("questionnaire", done);
            }
            break;
          }
          reply = await direct.apply(parsed.applyData !== null ? { ...body, applyData: parsed.applyData, qupData } : stepped ? { ...body, applyData: { [job.externalId]: {} }, qupData } : body);
          read = readApplyReply(reply.status, reply.json, job.externalId);
          // That step answered with Naukri's own page and no verdict (14 Dec, Kotak: the qup step). The window's Apply,
          // pressed once more, then applied with no question: the same request, sent once more here.
          // The same for any apply after the chat with no verdict (an empty reply, 13 Dec, Sailotech): sent once more,
          // Naukri says the job is applied, or shows what is still to answer.
          if (read.kind === "unclear") {
            await writeEvent(applicationId, "diagnostic", `Naukri direct: after the chat Naukri answered ${replyShape(reply)}; sending the apply once more, as pressing Apply again does`.slice(0, 300));
            reply = await direct.apply(body);
            read = readApplyReply(reply.status, reply.json, job.externalId);
            pressedAgain = true;
          }
          break;
        }
        asked += 1;
        if (asked > maxQuestions) return fallback("too_many_questions", `its chat asked more than ${maxQuestions} questions`);
        if (asked === 1) await writeEvent(applicationId, "inspect", "Naukri opened its questions");
        const question = parsed.question;
        const { resolved } = await resolveForm({ userId, source: "naukri", fields: [question.field], profile, answers, job: jobInfo, draftEssays: true, log: resolveLog, earlier });
        const value = resolved.values[0];
        const pendingOf = () => (resolved.pending.length > 0 ? resolved.pending : [{ key: customQuestionKey(question.field.label), label: question.field.label, type: question.field.type, options: question.field.options, required: question.field.required }]);
        if (!value && !(question.skip && !question.field.required)) {
          // Asked once; the next run sends the apply again and answers it from the bank (as the window's run does).
          await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: pendingOf() as Prisma.InputJsonValue, fields: filled as Prisma.InputJsonValue });
          await writeEvent(applicationId, "ask_user", "Naukri asked a question your agent could not answer");
          void notifyNeedsInput(applicationId, "answers");
          return true;
        }
        const botInput = replyInputFor(question, parsed.options, value ? value.value : null, parsed.format);
        if (!botInput) {
          // The saved answer names none of Naukri's options: nothing was sent while the question is open.
          await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: pendingOf() as Prisma.InputJsonValue, fields: filled as Prisma.InputJsonValue });
          await writeEvent(applicationId, "ask_user", `Saved answer did not fit "${question.field.label.slice(0, 60)}"`);
          void notifyNeedsInput(applicationId, "answers");
          return true;
        }
        let next: DirectReply;
        try {
          next = await direct.respond(conversation, botInput);
        } catch (error) {
          // No answer to an answer (14 Dec, Sailotech: a proxy 504): whether Naukri took it is unknown, so it is never
          // sent twice. The apply is, as pressing Apply again does: Naukri shows its chat where it stands, or applies.
          if (!(error instanceof DirectTransient) || restarts >= 2) throw error;
          restarts += 1;
          pressedAgain = true;
          await writeEvent(applicationId, "diagnostic", `Naukri direct: ${error.message}; sending the apply again, as pressing Apply again does`.slice(0, 300));
          reply = await direct.apply(body);
          read = readApplyReply(reply.status, reply.json, job.externalId);
          if (read.kind !== "questions") break;
          const again = (reply.json as { chatbotResponse?: { currentConversationName?: unknown } }).chatbotResponse;
          if (typeof again?.currentConversationName !== "string" || !again.currentConversationName) return fallback("no_conversation", `its questions came with no conversation (${replyShape(reply)})`);
          conversation = again.currentConversationName;
          bot = again;
          asked = 0;
          filled.length = 0;
          continue;
        }
        if (next.status !== 200 || next.json === null) return fallback("chat_reply", `its chat answered ${replyShape(next)}`);
        if (value) {
          chatAnswers.set(sameQuestion(question.field.label), value);
          filled.push({ key: value.key, label: value.label, value: value.value, source: value.source, selector: value.selector, basis: value.basis });
          await writeEvent(applicationId, "fill", `Filled ${value.key}`, undefined, { key: value.key, source: value.source, selector: value.selector, ...(value.basis ? { basis: value.basis } : {}) } as Prisma.InputJsonValue);
        }
        bot = next.json;
      }
    }
    // A questionnaire with no chat: answered the same way.
    if (read.kind !== "sent" && read.kind !== "already_applied" && afterChat === null && !pressedAgain && questionnaireOf(reply.json, job.externalId).kind !== "none") {
      afterChat = { applyData: false, customJobs: false, firstShape: shapeOf(reply.json).slice(0, 300) };
      const done = await answerQuestionnaire(reply.json);
      if (done === "asked") return true;
      if (done !== "sent") return fallback("questionnaire", done);
    }
    if (read.kind === "sent") {
      if (asked === 0) await writeEvent(applicationId, "inspect", "Found 0 fields");
      await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), fields: filled as Prisma.InputJsonValue, pendingQuestions: [], error: null });
      await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${read.evidence} (sent directly)`.slice(0, 300));
      await evidence(reply, asked);
      void trackSubmitted(applicationId);
      if (!mock) void sendPush(userId, { title: `Sent to ${jobInfo.company}`, body: `Your agent sent your ${jobInfo.title} application on Naukri.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` }).catch(() => undefined);
      return true;
    }
    if (read.kind === "already_applied") {
      // After a send of ours on an earlier run (this run's own attempt is one), Naukri recorded it: sent.
      const attempts = await db.applicationEvent.count({ where: { applicationId, type: SUBMIT_ATTEMPT } });
      if (attempts > 1 || pressedAgain) {
        await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), pendingQuestions: [], error: null });
        await writeEvent(applicationId, "submit", "Application submitted. Confirmation: Naukri says this job is applied after your agent's earlier send");
        await evidence(reply, asked);
        void trackSubmitted(applicationId);
        return true;
      }
      await block(applicationId, "already_applied_on_site", "You had already applied to this job on Naukri yourself");
      return true;
    }
    if (read.kind === "company_site" && read.url && !naukriOwnPage(read.url)) {
      const message = "Naukri sends this job's applications to the company's own site. Apply there.";
      await writeEvent(applicationId, "error", message);
      await setApp(applicationId, { status: "failed", error: message });
      return true;
    }
    if (afterChat) {
      // 14 Dec: an employer's questionnaire came back after the chat (jobs[].questionnaire, userPrefilledData); its
      // shape and what the apply carried, so the next reader fix needs no other run.
      const jobs = (reply.json as { jobs?: Array<{ questionnaire?: unknown }> } | null)?.jobs;
      const questionnaire = Array.isArray(jobs) ? jobs[0]?.questionnaire : undefined;
      await writeEvent(applicationId, "diagnostic", `Naukri direct: after the chat (applyData ${afterChat.applyData ? "sent" : "none"}, qup ${afterChat.customJobs ? "sent" : "none"}) Naukri answered ${replyShape(reply)}`.slice(0, 300), undefined, { ...afterChat, questionnaire: shapeOf(questionnaire, 0).slice(0, 400), userPrefilledData: shapeOf((reply.json as { userPrefilledData?: unknown } | null)?.userPrefilledData, 0).slice(0, 300) } as Prisma.InputJsonValue);
    }
    return fallback(`apply_${read.kind}`, read.kind === "refused" || read.kind === "unclear" ? read.detail : `Naukri answered ${replyShape(reply)}`);
  } catch (error) {
    if (error instanceof DirectUnsure) return fallback(error.code, error.message);
    return fallback("error", error instanceof Error ? error.message.slice(0, 160) : "error");
  } finally {
    await direct.close();
  }
}

/**
 * Foundit's apply as Foundit's own requests, with the user's sealed session through the user's own proxy and no browser
 * (F5, docs/foundit/TDD.md 13.3, 13.7). Foundit's Apply is `canJobApply`: it SENDS the application, so check('submit')
 * and the submit_attempt event come first, as before a press. A 400 names the next step: the screening questions (each
 * through resolveForm: guess and send, never a sensitive key drafted, a question nothing answers asked once), the
 * profile to use, or the apply once more. Foundit's 200 is the evidence; its DUPLICATE_APPLY after an attempt of ours is
 * too. No window path exists for Foundit yet, so a step not handled here ends the run unsent with its reason, and a reply
 * not understood after a send is "check it" (pending_verification), never "sent".
 */
async function runFounditDirect(
  input: SiteRunInput,
  jobInfo: JobInfo,
  resolveLog: (message: string, data?: Record<string, unknown>) => Promise<void>,
  stopSite: (stop: "needs_signin" | "challenge" | "refused" | "error", detail: string) => Promise<Error>,
  maxAttempts: number,
) {
  const { application, job, profile, answers, mock } = input;
  const applicationId = application.id;
  const userId = application.userId;
  const attempt = application.attempt + 1;
  const fail = async (message: string) => {
    await writeEvent(applicationId, "error", message);
    await setApp(applicationId, { status: "failed", error: message });
  };
  let direct: FounditDirect;
  try {
    direct = await FounditDirect.open(userId, mock ? { mockUrl: job.applyUrl } : {});
  } catch (error) {
    if (error instanceof DirectUnsure && error.code === "no_session") {
      const stopped = await stopSite("needs_signin", "no saved Foundit sign-in");
      return fail(stopped.message);
    }
    return fail(`Foundit could not be reached: ${error instanceof Error ? error.message.slice(0, 160) : "error"}. Nothing was sent.`);
  }
  const filled: FilledField[] = [];
  let sent = false;
  try {
    const submitCheck = await check("submit", { applicationId, isTest: profile.isTest, adapterSource: mock ? "mock" : "foundit", profileEmail: profile.email });
    if (!submitCheck.ok) {
      await setApp(applicationId, { status: "blocked", error: submitCheck.rule });
      return;
    }
    await setApp(applicationId, { status: "filling" });
    await writeEvent(applicationId, SUBMIT_ATTEMPT, "Foundit's Apply is being sent directly (Foundit's own request, no browser): from here the application may have been sent");
    sent = true;
    let reply = await direct.apply(job.externalId);
    let read: FounditRead = readFounditReply(reply.status, reply.json);
    let steps = 0;
    let asked = 0;
    const jobRef = { jobId: Number(job.externalId) || job.externalId };
    while (read.kind === "questions" || read.kind === "profiles" || read.kind === "again") {
      steps += 1;
      if (steps > 3) {
        read = { kind: "unclear", detail: "it asked for more steps than its page shows" };
        break;
      }
      if (read.kind === "profiles") {
        await writeEvent(applicationId, "resolve", "Foundit asked which of your Foundit profiles to use: your active one");
        reply = await direct.step({ job: jobRef, profileId: read.profileId, multipleProfilePopUpVisible: false });
      } else if (read.kind === "again") {
        reply = await direct.step({ job: jobRef });
      } else {
        const questions = read.questions;
        if (questions.length > 15) {
          read = { kind: "unclear", detail: "its screening has more than 15 questions" };
          break;
        }
        await writeEvent(applicationId, "inspect", `Foundit's screening: ${questions.length} question(s)`);
        const fields: FormField[] = questions.map((entry) => ({
          selector: `foundit-q-${entry.questionNumber}`,
          label: entry.question,
          type: entry.type === "radio" ? "select" : "textarea",
          required: true,
          ...(entry.type === "radio" ? { options: ["Yes", "No"] } : { maxLength: FOUNDIT_TEXT_MAX }),
        }));
        const { resolved } = await resolveForm({ userId, source: "foundit", fields, profile, answers, job: jobInfo, draftEssays: true, log: resolveLog });
        const out: Array<{ question: string; type: string; questionNumber: number; answer: string }> = [];
        const pending: Array<{ key: string; label: string; type: string; options?: string[]; required: boolean }> = [];
        for (const [index, entry] of questions.entries()) {
          const field = fields[index];
          const value = resolved.values.find((item) => item.selector === field.selector) ?? null;
          const answer = value ? founditAnswer(entry.type, value.value) : null;
          if (!answer) {
            pending.push(resolved.pending.find((item) => item.label === field.label) ?? { key: customQuestionKey(field.label), label: field.label, type: field.type, options: field.options, required: true });
            continue;
          }
          out.push({ question: entry.question, type: entry.type, questionNumber: entry.questionNumber, answer });
          const item = { key: value!.key, label: value!.label, value: answer, source: value!.source, selector: field.selector, basis: value!.basis };
          filled.push(item);
          await writeEvent(applicationId, "fill", `Filled ${item.key}`, undefined, { key: item.key, source: item.source, selector: item.selector, ...(item.basis ? { basis: item.basis } : {}) } as Prisma.InputJsonValue);
        }
        if (pending.length > 0) {
          // Foundit records nothing until the answers are sent: asked once, the next run sends Apply again and answers.
          await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: pending as Prisma.InputJsonValue, fields: filled as Prisma.InputJsonValue });
          await writeEvent(applicationId, "ask_user", "Foundit's screening asked something your agent could not answer");
          void notifyNeedsInput(applicationId, "answers");
          return;
        }
        asked += questions.length;
        reply = await direct.step({ job: jobRef, answers: out });
      }
      read = readFounditReply(reply.status, reply.json);
    }
    const measured = { path: "foundit_direct", ms: Date.now() - direct.started, bytes: direct.bytes(), questions: asked, steps };
    await writeEvent(applicationId, "diagnostic", `Foundit direct: ${(measured.ms / 1000).toFixed(1)} s, ${Math.round(measured.bytes / 1000)} kB through the proxy, ${asked} question(s); Foundit answered ${founditReplyShape(reply)}`.slice(0, 300), undefined, measured as Prisma.InputJsonValue);
    const submitted = async (evidence: string) => {
      await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), fields: filled as Prisma.InputJsonValue, pendingQuestions: [], error: null });
      await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${evidence} (sent directly)`.slice(0, 300));
      void trackSubmitted(applicationId);
      if (!mock) void sendPush(userId, { title: `Sent to ${jobInfo.company}`, body: `Your agent sent your ${jobInfo.title} application on Foundit.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` }).catch(() => undefined);
    };
    switch (read.kind) {
      case "sent":
        return submitted(read.evidence);
      case "already_applied": {
        // After an Apply of ours (an earlier run's, this run's step, or this run's Apply whose answer was lost), Foundit
        // recorded it: sent. Else the user's own.
        const attempts = await db.applicationEvent.count({ where: { applicationId, type: SUBMIT_ATTEMPT } });
        if (attempts > 1 || steps > 0 || direct.lostAnswers > 0) return submitted("Foundit says this job is applied after your agent's Apply");
        await block(applicationId, "already_applied_on_site", "You had already applied to this job on Foundit yourself");
        return;
      }
      case "company_site":
        return fail("Foundit sends this job's applications to the company's own site. Apply there.");
      case "profile_needed":
        return fail(`Foundit wants your Foundit profile completed before it takes applications (${read.action}). Complete it on Foundit, then retry. Nothing was sent.`);
      case "closed":
        await db.job.update({ where: { id: job.id }, data: { closedAt: new Date() } }).catch(() => undefined);
        return fail("This job is no longer open on Foundit");
      case "signed_out":
        return fail((await stopSite("needs_signin", "Foundit answered signed out")).message);
      case "refused":
        return fail((await stopSite("refused", read.detail)).message);
      default: {
        const uncertain = `Foundit's Apply was sent, then ${read.kind === "unclear" ? read.detail : "it answered in a way not read"}. It may have been sent; check Foundit's "Applied" list.`;
        await writeEvent(applicationId, "verify", uncertain);
        await recordAfterSubmit(applicationId, { status: "pending_verification", error: uncertain });
        return;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "apply failed";
    // No answer at all: sending Apply again is safe (Foundit answers DUPLICATE_APPLY if the first one went through).
    if (error instanceof DirectTransient && attempt < maxAttempts) {
      await writeEvent(applicationId, "retry", message);
      await setApp(applicationId, { status: "queued", error: message });
      await enqueueApply(applicationId, 20 * attempt);
      return;
    }
    if (sent) {
      const uncertain = `Foundit's Apply was sent, then: ${message}. It may have been sent; check Foundit's "Applied" list.`;
      await writeEvent(applicationId, "verify", uncertain);
      await recordAfterSubmit(applicationId, { status: "pending_verification", error: uncertain });
      return;
    }
    await fail(message);
  } finally {
    await direct.close();
  }
}

/**
 * LinkedIn's Easy Apply as LinkedIn's own requests, with the user's sealed session through the user's own proxy and no
 * browser (L2, docs/linkedin/TDD.md 4.3). Three reads first (the job, its questions, the Easy Apply screen with its
 * answer keys and its submit template); a question of a kind not read, or a screen not read, ends the run unsent with
 * its reason, as there is no window path. Contact details and the resume are the user's own LinkedIn account's (its
 * own fill, its chosen resume; the phone from the profile when LinkedIn has none). Every other question goes through
 * resolveForm (guess and send, never a sensitive key drafted, a question nothing answers asked once); LinkedIn's own
 * saved answers are never sent unsourced. "Follow <company>" always goes unticked. Then check('submit'), the
 * submit_attempt event and the one submit: LinkedIn's reply with no errors and the job "Applied" is the evidence. The
 * submit is never sent twice: a lost or unread answer is settled by reading the job (applied or not).
 */
async function runLinkedinDirect(
  input: SiteRunInput,
  jobInfo: JobInfo,
  resolveLog: (message: string, data?: Record<string, unknown>) => Promise<void>,
  stopSite: (stop: "needs_signin" | "challenge" | "refused" | "error", detail: string) => Promise<Error>,
  maxAttempts: number,
) {
  const { application, job, profile, answers, mock } = input;
  const applicationId = application.id;
  const userId = application.userId;
  const attempt = application.attempt + 1;
  const jobId = job.externalId;
  const fail = async (message: string) => {
    await writeEvent(applicationId, "error", message);
    await setApp(applicationId, { status: "failed", error: message });
  };
  let direct: LinkedinDirect;
  try {
    direct = await LinkedinDirect.open(userId, mock ? { mockUrl: job.applyUrl } : {});
  } catch (error) {
    if (error instanceof DirectUnsure && error.code === "no_session") return fail((await stopSite("needs_signin", "no saved LinkedIn sign-in")).message);
    return fail(`LinkedIn could not be reached: ${error instanceof Error ? error.message.slice(0, 160) : "error"}. Nothing was sent.`);
  }
  const filled: FilledField[] = [];
  let sent = false;
  // A read's refusal: signed out, or LinkedIn turned it away (its 999 is its automation block). Nothing was sent.
  const readStop = async (status: number, what: string) => {
    if (status === 401) return fail((await stopSite("needs_signin", `LinkedIn answered ${what} signed out (401)`)).message);
    if (status === 403 || status === 429 || status === 999) return fail((await stopSite("refused", `LinkedIn refused ${what} (${status})`)).message);
    return fail(`LinkedIn answered ${what} with ${status}. Nothing was sent.`);
  };
  const submitted = async (evidence: string) => {
    await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), fields: filled as Prisma.InputJsonValue, pendingQuestions: [], error: null });
    await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${evidence} (sent directly)`.slice(0, 300));
    void trackSubmitted(applicationId);
    if (!mock) void sendPush(userId, { title: `Sent to ${jobInfo.company}`, body: `Your agent sent your ${jobInfo.title} application on LinkedIn.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` }).catch(() => undefined);
  };
  // After a submit whose answer was lost or not read: LinkedIn's own record of the job says whether it went.
  const settle = async (why: string) => {
    const again = await direct.job(jobId).catch(() => null);
    const read = again?.status === 200 ? readLinkedinJob(again.json) : null;
    if (read?.kind === "applied") return submitted(`LinkedIn's job record says applied after your agent's submit (${why})`);
    const uncertain = `LinkedIn's submit was sent, then ${why}. It may have been sent; check LinkedIn's "Applied" jobs.`;
    await writeEvent(applicationId, "verify", uncertain.slice(0, 300));
    await recordAfterSubmit(applicationId, { status: "pending_verification", error: uncertain });
  };
  try {
    // 1. The job: Easy Apply, open, not applied.
    const jobReply = await direct.job(jobId);
    if (jobReply.status !== 200) return readStop(jobReply.status, "the job");
    const posting = readLinkedinJob(jobReply.json);
    if (posting.kind === "applied") {
      const attempts = await db.applicationEvent.count({ where: { applicationId, type: SUBMIT_ATTEMPT } });
      if (attempts > 0) return submitted("LinkedIn's job record says applied after your agent's earlier submit");
      await block(applicationId, "already_applied_on_site", "You had already applied to this job on LinkedIn yourself");
      return;
    }
    if (posting.kind === "closed") {
      await db.job.update({ where: { id: job.id }, data: { closedAt: new Date() } }).catch(() => undefined);
      return fail("This job is no longer open on LinkedIn");
    }
    if (posting.kind === "company_site") return fail("LinkedIn sends this job's applications to the company's own site. Apply there. Nothing was sent.");
    if (posting.kind === "unclear") return fail(`LinkedIn's job record was not read: ${posting.detail}. Nothing was sent.`);
    if (posting.limitReached) return fail("LinkedIn says this job has reached its limit of applications. Nothing was sent.");

    // 2. The questions, and 3. the Easy Apply screen with its answer keys.
    const questionReply = await direct.questions(jobId);
    if (questionReply.status !== 200) return readStop(questionReply.status, "the form's questions");
    const questions = readLinkedinQuestions(questionReply.json);
    const formReply = await direct.form(jobId, posting.company || jobInfo.company);
    if (formReply.status !== 200) return readStop(formReply.status, "the Easy Apply form");
    const form = readLinkedinForm(formReply.text);
    if (!form) return fail("LinkedIn's Easy Apply form came back in a shape not read. Nothing was sent.");
    await writeEvent(applicationId, "inspect", `LinkedIn's Easy Apply: ${questions.filter((q) => !q.standard).length} question(s) beside contact details and resume, ${form.keys.length} answer key(s)`);
    if (form.unread.length > 0) return fail(`LinkedIn's form asks a list or date question, which your agent does not answer yet. Nothing was sent.`);
    const keysOf = (q: LinkedinQuestion) => form.keys.filter((key) => questionIdOfKey(key) === q.questionId);
    const out = new Map<string, string>();

    // Contact details and the resume: the user's own LinkedIn account's.
    for (const q of questions.filter((entry) => entry.standard)) {
      for (const key of keysOf(q)) {
        const start = form.start.get(key);
        if (start && start.value !== "") continue;
        if (/::phoneNumber$/.test(key) && profile.phone) {
          const digits = profile.phone.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
          out.set(key, digits);
          filled.push({ key: "phone", label: q.label, value: digits, source: "resume", selector: `linkedin-q-${q.questionId}` });
          continue;
        }
        if (/::phoneCountryCode$/.test(key)) {
          out.set(key, "in");
          continue;
        }
        if (/::selectedResume$/.test(key)) return fail("You have no resume on LinkedIn to send. Add one on LinkedIn (Jobs, Application settings), then retry. Nothing was sent.");
        if (q.required) return fail(`LinkedIn's form has no ${q.label.toLowerCase() || "contact detail"} from your LinkedIn account. Add it on LinkedIn, then retry. Nothing was sent.`);
      }
    }
    if (!form.keys.some((key) => /::selectedResume$/.test(key) && form.start.get(key)?.value)) {
      if (form.keys.some((key) => /::selectedResume$/.test(key))) return fail("You have no resume on LinkedIn to send. Add one on LinkedIn, then retry. Nothing was sent.");
    } else {
      filled.push({ key: "resume", label: "Resume", value: "your latest resume on LinkedIn", source: "resume", selector: "linkedin-resume" });
    }

    // Every other question through resolveForm; a kind not read ends the run unsent.
    const custom = questions.filter((entry) => !entry.standard);
    if (custom.length > 15) return fail("LinkedIn's form has more than 15 questions. Nothing was sent.");
    for (const q of custom) {
      const keys = keysOf(q);
      if (q.kind === "other" || keys.length > 1 || (keys.length === 0 && q.required)) {
        return fail(`LinkedIn's form asks "${q.label.slice(0, 80)}" in a way your agent does not answer yet (${q.kind === "other" ? q.component || "unknown" : `${keys.length} keys`}). Nothing was sent.`);
      }
    }
    const asked = custom.filter((q) => keysOf(q).length === 1);
    const fields: FormField[] = asked.map((q) => ({
      selector: `linkedin-q-${q.questionId}`,
      label: q.label,
      type: q.kind === "number" ? "number" : q.kind === "choice" ? "select" : q.kind,
      required: q.required,
      ...(q.kind === "choice" ? { options: q.options } : q.kind === "text" ? { maxLength: LINKEDIN_LINE_MAX } : {}),
    }));
    const pending: PendingQuestion[] = [];
    if (fields.length > 0) {
      const { resolved } = await resolveForm({ userId, source: "linkedin", fields, profile, answers, job: jobInfo, draftEssays: true, log: resolveLog });
      for (const [index, q] of asked.entries()) {
        const field = fields[index];
        const key = keysOf(q)[0];
        const value = resolved.values.find((item) => item.selector === field.selector) ?? null;
        const answer = value ? linkedinAnswer(q, value.value) : null;
        if (!answer) {
          // An optional question nothing answers goes empty: LinkedIn's own saved answer is never sent unsourced.
          if (!q.required) {
            out.set(key, "");
            continue;
          }
          pending.push(resolved.pending.find((item) => item.label === field.label) ?? { key: customQuestionKey(field.label), label: field.label, type: field.type, options: field.options, required: true });
          continue;
        }
        out.set(key, answer);
        const item = { key: value!.key, label: value!.label, value: answer, source: value!.source, selector: field.selector, basis: value!.basis };
        filled.push(item);
        await writeEvent(applicationId, "fill", `Filled ${item.key}`, undefined, { key: item.key, source: item.source, selector: item.selector, ...(item.basis ? { basis: item.basis } : {}) } as Prisma.InputJsonValue);
      }
    }
    if (pending.length > 0) {
      // LinkedIn records nothing until the submit: asked once, the next run reads the form again and answers.
      await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: pending as Prisma.InputJsonValue, fields: filled as Prisma.InputJsonValue });
      await writeEvent(applicationId, "ask_user", "LinkedIn's Easy Apply asked something your agent could not answer");
      void notifyNeedsInput(applicationId, "answers");
      return;
    }

    // 4. The submit: once, after the rules.
    const submitCheck = await check("submit", { applicationId, isTest: profile.isTest, adapterSource: mock ? "mock" : "linkedin", profileEmail: profile.email });
    if (!submitCheck.ok) {
      await setApp(applicationId, { status: "blocked", error: submitCheck.rule });
      return;
    }
    await setApp(applicationId, { status: "filling" });
    await writeEvent(applicationId, SUBMIT_ATTEMPT, "LinkedIn's Easy Apply is being submitted directly (LinkedIn's own request, sent from your signed-in LinkedIn window): from here the application may have been sent");
    sent = true;
    let read: LinkedinSubmitRead;
    try {
      const reply = await direct.submit(jobId, linkedinSubmitBody(form, out));
      read = readLinkedinSubmit(reply.status, reply.text, jobId);
    } catch (error) {
      if (error instanceof DirectUnsure && error.code === "submit_lost") return settle("its answer never came back");
      throw error;
    }
    const measured = { path: "linkedin_direct", ms: Date.now() - direct.started, bytes: direct.bytes(), questions: asked.length };
    await writeEvent(applicationId, "diagnostic", `LinkedIn direct: ${(measured.ms / 1000).toFixed(1)} s, ${Math.round(measured.bytes / 1000)} kB of calls, ${asked.length} question(s); LinkedIn answered ${read.kind}`.slice(0, 300), undefined, measured as Prisma.InputJsonValue);
    switch (read.kind) {
      case "sent":
        return submitted(read.evidence);
      case "form_errors":
        // LinkedIn turned the answers away: nothing was recorded.
        return fail(`LinkedIn turned the application away: ${read.detail.slice(0, 160)}. Nothing was sent.`);
      case "signed_out":
        return fail((await stopSite("needs_signin", "LinkedIn answered the submit signed out")).message);
      case "refused":
        await stopSite("refused", read.detail);
        return settle(read.detail);
      default:
        return settle(read.detail);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "apply failed";
    if (sent) return settle(message);
    // A read with no answer: nothing was sent, so the run may go again.
    if (error instanceof DirectTransient && attempt < maxAttempts) {
      await writeEvent(applicationId, "retry", message);
      await setApp(applicationId, { status: "queued", error: message });
      await enqueueApply(applicationId, 20 * attempt);
      return;
    }
    await fail(`${message}. Nothing was sent.`);
  } finally {
    await direct.close();
  }
}

/**
 * Hirist's apply as Hirist's own requests, with the user's sealed session through the user's own proxy and no browser
 * (docs/hirist/TDD.md 13.4; HIRIST_DIRECT_APPLY=1). The same rules as the window's run. Only Hirist's session check, which
 * names no job, goes before check('submit') and the submit attempt; every call naming the job comes after them (13.2:
 * the questionnaire is not proven read-only, so it counts as part of the apply). Every question through resolveForm
 * (guess and send, pay and notice from the standing answers, never drafted), a question nothing answers asked once, and
 * Hirist's JSON reply as the evidence. A check stops the run as the window's does (never answered, never the window).
 * True when the run is decided here; false to apply in the browser instead. The window's run after a fallback reads the
 * job page first, so an apply this path may have sent is counted as sent there ("Applied" after our attempt).
 */
async function runHiristDirect(
  input: SiteRunInput,
  jobInfo: JobInfo,
  resolveLog: (message: string, data?: Record<string, unknown>) => Promise<void>,
  maxQuestions: number,
  stopSite: (stop: "needs_signin" | "challenge" | "refused" | "error", detail: string) => Promise<Error>,
): Promise<boolean> {
  const { application, job, profile, answers, mock } = input;
  const applicationId = application.id;
  const userId = application.userId;
  // Every fallback carries its reason code (data.fallback) for the weekly tally (naukri-direct-report.ts --site hirist).
  const fallback = async (code: string, detail: string) => {
    await writeEvent(applicationId, "diagnostic", `Hirist direct: ${detail}; applying in the browser instead`.slice(0, 300), undefined, { path: "hirist_direct", fallback: code } as Prisma.InputJsonValue);
    return false;
  };
  let direct: HiristDirect;
  try {
    direct = await HiristDirect.open(userId, mock ? { mockUrl: job.applyUrl } : {});
  } catch (error) {
    return fallback(error instanceof DirectUnsure ? error.code : "no_session", error instanceof Error ? error.message.slice(0, 160) : "no session");
  }
  const filled: FilledField[] = [];
  const earlier = await earlierOf(applicationId);
  let asked = 0;
  const evidence = async (reply: { status: number; json: unknown }) =>
    writeEvent(applicationId, "diagnostic", `Hirist direct: ${((Date.now() - direct.started) / 1000).toFixed(1)} s, ${Math.round(direct.bytes() / 1000)} kB through the proxy, ${asked} question(s); Hirist answered ${hiristShape(reply)}`.slice(0, 300), undefined, { path: "hirist_direct", ms: Date.now() - direct.started, bytes: direct.bytes(), questions: asked } as Prisma.InputJsonValue);
  try {
    // Names no job: Hirist's own session check (and its refresh on a 406).
    await direct.signIn();
    const submitCheck = await check("submit", { applicationId, isTest: profile.isTest, adapterSource: mock ? "mock" : "hirist", profileEmail: profile.email });
    if (!submitCheck.ok) {
      await setApp(applicationId, { status: "blocked", error: submitCheck.rule });
      return true;
    }
    await setApp(applicationId, { status: "filling" });
    await writeEvent(applicationId, SUBMIT_ATTEMPT, "Hirist's apply is being sent directly (Hirist's own requests, no browser): from here the application may have been sent");
    await direct.screeningSignIn();
    const asking = await direct.questionnaire(job.externalId);
    if (asking.status < 200 || asking.status >= 300) return fallback("screening_unread", `its screening service answered ${hiristShape(asking)}`);
    const screening = screeningOf(asking.json);
    if (screening.kind === "unsupported") {
      await writeEvent(applicationId, "diagnostic", `Hirist direct: the questionnaire was ${shapeOf(asking.json).slice(0, 200)}`);
      return fallback("screening_kind", `its screening has ${screening.detail}`);
    }
    let screened = false;
    if (screening.kind === "questions") {
      if (screening.questions.length > maxQuestions) return fallback("too_many_questions", `its screening has more than ${maxQuestions} questions`);
      await writeEvent(applicationId, "inspect", `Hirist's screening: ${screening.questions.length} question(s)`);
      const { resolved } = await resolveForm({ userId, source: "hirist", fields: screening.questions.map((question) => question.field), profile, answers, job: jobInfo, draftEssays: true, log: resolveLog, earlier });
      const out: Array<{ id: string | number; answer: ScreeningAnswer }> = [];
      const pending: PendingQuestion[] = [];
      const fills: FilledField[] = [];
      for (const question of screening.questions) {
        const value = resolved.values.find((entry) => entry.selector === question.field.selector) ?? null;
        const answer = value ? answerOf(question, value.value) : null;
        if (answer === null) {
          if (question.field.required) pending.push(resolved.pending.find((entry) => entry.label === question.field.label) ?? { key: customQuestionKey(question.field.label), label: question.field.label, type: question.field.type, options: question.field.options, required: true });
          continue;
        }
        out.push({ id: question.id, answer });
        fills.push({ key: value!.key, label: value!.label, value: answerText(question, answer), source: value!.source, selector: value!.selector, basis: value!.basis });
      }
      if (pending.length > 0) {
        // Asked once; nothing of the screening was sent. The next run answers it from the bank.
        await setApp(applicationId, { status: "needs_input", attempt: application.attempt, pendingQuestions: pending as Prisma.InputJsonValue, fields: fills as Prisma.InputJsonValue });
        await writeEvent(applicationId, "ask_user", "Hirist's screening asked something your agent could not answer");
        void notifyNeedsInput(applicationId, "answers");
        return true;
      }
      for (const entry of fills) {
        filled.push(entry);
        await writeEvent(applicationId, "fill", `Filled ${entry.key}`, undefined, { key: entry.key, source: entry.source, selector: entry.selector, ...(entry.basis ? { basis: entry.basis } : {}) } as Prisma.InputJsonValue);
      }
      asked = screening.questions.length;
      const response = await direct.questionResponse(responseBody(screening.questionnaireId, direct.seekerId, job.externalId, out));
      if (response.status < 200 || response.status >= 300) return fallback("screening_refused", `its screening service answered the answers with ${hiristShape(response)}`);
      screened = true;
      const complete = await direct.assessmentComplete(job.externalId);
      // 14 Dec, the first live direct apply (BitScale): Hirist took the application with the answers and refused this step
      // (400), and its page then showed the job applied. So a refusal here is not a handover: the apply says where it
      // stands, "already applied" after our answers is sent, a screening Hirist still wants is its refusal (the browser).
      if (complete.status < 200 || complete.status >= 300) await writeEvent(applicationId, "diagnostic", `Hirist direct: marking the screening done answered ${hiristShape(complete)}; the apply says where it stands`.slice(0, 300));
    } else {
      await writeEvent(applicationId, "inspect", "Found 0 fields");
    }
    const reply = await direct.apply(job.externalId);
    const read = readHiristApply(reply.status, reply.json);
    if (read.kind === "sent") {
      await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), fields: filled as Prisma.InputJsonValue, pendingQuestions: [], error: null });
      await writeEvent(applicationId, "submit", `Application submitted. Confirmation: ${read.evidence} (sent directly)`.slice(0, 300));
      await evidence(reply);
      void trackSubmitted(applicationId);
      if (!mock) void sendPush(userId, { title: `Sent to ${jobInfo.company}`, body: `Your agent sent your ${jobInfo.title} application on Hirist.`, url: `/applications/${applicationId}`, tag: `app-${applicationId}` }).catch(() => undefined);
      return true;
    }
    if (read.kind === "already_applied") {
      // After a send of ours (an earlier run's attempt, or this run's apply sent again after no answer): sent.
      const attempts = await db.applicationEvent.count({ where: { applicationId, type: SUBMIT_ATTEMPT } });
      if (attempts > 1 || screened || direct.applySends > 1) {
        await recordAfterSubmit(applicationId, { status: "submitted", submittedAt: new Date(), fields: filled as Prisma.InputJsonValue, pendingQuestions: [], error: null });
        await writeEvent(applicationId, "submit", "Application submitted. Confirmation: Hirist says this job is applied after your agent's send");
        await evidence(reply);
        void trackSubmitted(applicationId);
        return true;
      }
      await block(applicationId, "already_applied_on_site", "You had already applied to this job on Hirist yourself");
      return true;
    }
    return fallback(`apply_${read.kind}`, read.detail);
  } catch (error) {
    if (error instanceof HiristCheck) {
      // Never answered, and not the window either: it would meet the same check on more data.
      const stopped = await stopSite(error.stop, error.message);
      await writeEvent(applicationId, "diagnostic", `Hirist direct: ${error.message}`, undefined, { path: "hirist_direct", stop: error.stop } as Prisma.InputJsonValue);
      await writeEvent(applicationId, "error", stopped.message);
      await setApp(applicationId, { status: "failed", error: stopped.message });
      return true;
    }
    if (error instanceof DirectUnsure) return fallback(error.code, error.message);
    return fallback("error", error instanceof Error ? error.message.slice(0, 160) : "error");
  } finally {
    await direct.close();
  }
}
