import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ApplicationActions } from "@/components/application-actions";
import { AutoRefresh } from "@/components/auto-refresh";
import { NeedsInputDialog } from "@/components/needs-input-dialog";
import { buttonVariants } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Icon } from "@/components/ui/icons";
import { CompanyMark, StatusPill } from "@/components/ui/marks";
import { EmptyState, TrustPanel } from "@/components/patterns/content";
import { FailureCard, FieldList, ScreenshotFrame, Timeline, type StoryStep } from "@/components/patterns/detail";
import { DeckEmptyArt } from "@/components/patterns/drawings";
import { AgentStatus, LiveSteps, type LiveStep } from "@/components/patterns/agent-status";
import { Receipt } from "@/components/patterns/receipt";
import { BackTopBar } from "@/components/patterns/top-bar";
import { isAdmin } from "@/lib/admin";
import { boardLabel } from "@/lib/board-label";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { EVENT_LABEL } from "@/lib/event-labels";
import { explainOutcome } from "@/lib/explain";
import { groupFields } from "@/lib/field-groups";
import { buildReceipt } from "@/lib/receipt";
import { applicationVersion, STAGES, statusMeta } from "@/lib/status-meta";
import { buildSteps } from "@/lib/steps";
import { todaysPicksLeft, trackShareStep } from "@/modules/share";
import { ArrivalCard } from "./arrival-card";

const fieldsSchema = z.array(
  z.object({ key: z.string(), label: z.string(), value: z.string(), source: z.string(), selector: z.string().optional(), basis: z.string().optional() }),
);

const RUNNING = ["queued", "inspecting", "filling", "needs_input"];
const STOPPED = ["failed", "blocked", "cancelled"];
const ZONE = "Asia/Kolkata";

function clock(date: Date, seconds = false) {
  return date.toLocaleTimeString("en-IN", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });
}

/** "today, 10:42", "yesterday, 9:15", "8 Oct, 18:02" in India time. */
function when(date: Date) {
  const day = (value: Date) => value.toLocaleDateString("en-CA", { timeZone: ZONE });
  const now = new Date();
  const time = clock(date);
  if (day(date) === day(now)) return `today, ${time}`;
  if (day(date) === day(new Date(now.getTime() - 86_400_000))) return `yesterday, ${time}`;
  return `${date.toLocaleDateString("en-IN", { timeZone: ZONE, day: "numeric", month: "short" })}, ${time}`;
}

// Which audit event marks each step of buildSteps(), for the time beside it in the story.
const STEP_EVENT: Record<string, (event: { type: string; message: string }) => boolean> = {
  read: (event) => event.type === "inspect",
  prepared: (event) => event.type === "resolve" && !/security code/i.test(event.message),
  asked: (event) => event.type === "ask_user" && !/security code/i.test(event.message),
  filled: (event) => event.type === "fill",
  code: (event) => event.type === "resolve" && /security code received/i.test(event.message),
  submitted: (event) => event.type === "submit",
};

/**
 * The time beside each step of the story, in order down the page: a step takes its first event at or after the step
 * before it (a rerun logs the same kinds of event again, and one kind can start before another has finished), and
 * never shows an earlier time than the step above. Null for a step still to come or with no event.
 */
function stepTimes(steps: Array<{ key: string; state: string }>, events: Array<{ type: string; message: string; createdAt: Date }>, start: Date): Array<Date | null> {
  const times: Array<Date | null> = [];
  let reached = start;
  for (const step of steps) {
    const matches = events.filter((item) => STEP_EVENT[step.key]?.(item));
    const event = matches.find((item) => item.createdAt >= reached) ?? matches[0];
    if (!event || step.state === "todo") {
      times.push(null);
      continue;
    }
    if (event.createdAt > reached) reached = event.createdAt;
    times.push(reached);
  }
  return times;
}

// What the agent says in its "resolve" events while it works, and where those answers came from (resolveForm.ts).
const RESOLVED: Array<{ pattern: RegExp; label: (n: string) => string; source: string }> = [
  { pattern: /^Answered (\d+) from your saved answers/, label: (n) => `${n} you answered before`, source: "matched" },
  { pattern: /^Worked out (\d+) answers/, label: (n) => `${n} worked out from your resume`, source: "derived" },
  { pattern: /^Answered (\d+) from what you already told us/, label: (n) => `${n} from what you told me`, source: "user" },
  { pattern: /Drafted (\d+) essay answers/, label: (n) => `${n} written for this job`, source: "ai_draft" },
];

/**
 * The applying screen's steps (design/journey.html Applying): opened the form, the answers by where they came from,
 * then Submit. Built from the run's own events, so it moves while the agent works.
 */
function liveSteps(events: Array<{ type: string; message: string }>, status: string): LiveStep[] {
  // A rerun writes the same kinds of event again: each step takes the newest.
  const run = events;
  const inspect = run.findLast((event) => event.type === "inspect");
  const found = inspect?.message.match(/Found (\d+) fields/)?.[1];
  const filled = run.some((event) => event.type === "fill");
  const steps: LiveStep[] = [{ key: "open", label: "Opened their form", state: inspect ? "done" : status === "queued" ? "todo" : "now", tag: found ? `${found} fields` : undefined }];
  if (inspect) steps.push({ key: "resume", label: "Name, email, links", state: "done", source: "resume" });
  for (const item of RESOLVED) {
    const hit = run.findLast((event) => event.type === "resolve" && item.pattern.test(event.message));
    const n = hit?.message.match(item.pattern)?.[1];
    if (n && n !== "0") steps.push({ key: item.source, label: item.label(n), state: "done", source: item.source });
  }
  steps.push({ key: "fill", label: "Filling it in", state: filled ? "done" : inspect ? "now" : "todo" });
  steps.push({ key: "submit", label: "Press Submit", state: filled ? "now" : "todo" });
  return steps;
}

/** One line on where the answers came from: "Every answer came from your resume or from you. 1 note was written by your agent, marked below." */
function trustText(sources: string[]) {
  const drafts = sources.filter((source) => source === "ai_draft").length;
  const guesses = sources.filter((source) => source === "guessed").length;
  const base = sources.some((source) => source !== "ai_draft" && source !== "guessed") ? "Every answer came from your resume or from you." : "";
  const draftText = drafts === 0 ? "" : ` ${drafts} ${drafts === 1 ? "note was" : "notes were"} written by your agent, marked below.`;
  const guessText = guesses === 0 ? "" : ` ${guesses} ${guesses === 1 ? "answer is your agent's best guess" : "answers are your agent's best guesses"}, marked below with why.`;
  return `${guesses ? base.replace("Every answer", "The other answers") : base}${draftText}${guessText}`.trim();
}

export default async function ApplicationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ debug?: string; from?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (!user.hasProfile) redirect("/onboarding/resume");
  const { id } = await params;
  // The raw audit log is for the operator only (ADMIN_EMAILS) and only on ?debug=1 (24 Oct, owner).
  const query = await searchParams;
  const debug = isAdmin(user.email) && query.debug === "1";
  // Opened from a share link's Apply (Phase U5): the arrival card, with today's other picks.
  const fromShare = query.from === "share";
  const application = await db.application.findFirst({
    where: { id, userId: user.id },
    include: { events: { orderBy: { createdAt: "asc" } } },
  });
  const job = application
    ? await db.job.findUnique({
        where: { id: application.jobId },
        select: { title: true, location: true, applyUrl: true, source: true, company: { select: { name: true, logoUrl: true } } },
      })
    : null;

  if (!application) {
    return (
      <>
        <BackTopBar href="/applications" label="Application" backLabel="Back to applications" className="lg:hidden" />
        <EmptyState
          art={<DeckEmptyArt />}
          title="Application not found"
          text="It may have been removed, or it belongs to another account."
          actions={
            <Link href="/applications" className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
              Back to applications
            </Link>
          }
        />
      </>
    );
  }

  // Landed from a share link (Phase U7): the funnel's landing step.
  if (fromShare) await trackShareStep("landed", { jobId: application.jobId, userId: user.id, detail: application.id });
  const parsed = fieldsSchema.safeParse(application.fields ?? []);
  const fields = parsed.success ? parsed.data : [];
  const groups = groupFields(fields);
  const asksForCode = Array.isArray(application.pendingQuestions) && application.pendingQuestions.some((q) => (q as { key?: string })?.key === "security_code");
  const outcome = explainOutcome(application.status, application.error, application.status === "needs_input" ? (asksForCode ? "code" : "answers") : null);
  const company = job?.company.name ?? "Unknown company";
  const role = job?.title ?? "Application";
  const sent = application.status === "submitted";
  const stopped = STOPPED.includes(application.status);

  // The story: the swipe, then each step that has happened (or is happening) with the time of its event.
  // Like the design, steps still to come are not listed.
  const answers = { yours: fields.filter((field) => field.source !== "ai_draft" && field.source !== "guessed").length, drafted: fields.filter((field) => field.source === "ai_draft" || field.source === "guessed").length };
  const steps = buildSteps(application.events, application.status, answers);
  const times = stepTimes(steps, application.events, application.createdAt);
  const story: StoryStep[] = [
    { key: "swiped", time: clock(application.createdAt), title: "You picked this job", state: "done" as const },
    ...steps.map((step, index): StoryStep => {
      const at = times[index];
      // A step that waits for the user says so; "working on it now" is for the agent's own steps (e2e finding 7).
      const waitingOnUser = step.state === "current" && ((step.key === "asked" && application.status === "needs_input") || step.key === "code");
      const sub = waitingOnUser ? "waiting for you" : step.state === "current" ? "working on it now" : step.state === "stopped" ? "stopped here" : (step.note ?? null);
      const state: StoryStep["state"] = step.key === "submitted" && step.state === "done" ? "end" : step.state;
      return { key: step.key, time: at ? clock(at) : "", title: step.label, sub, state };
    }),
  ].filter((step) => step.state !== "todo");

  const counts = ["resume", "user", "matched", "derived", "default", "ai_draft", "guessed"]
    .map((source) => ({ source, count: fields.filter((field) => field.source === source).length }))
    .filter((item) => item.count > 0);
  const shot = application.events.find((event) => event.type === "screenshot");
  // Where a failed run stopped: the page as the agent last saw it (runner.ts captureFailure), newest attempt.
  const failShot = stopped ? application.events.findLast((event) => event.type === "screenshot" && /\/fail-\d+\.(png|jpg)$/.test(event.message ?? "")) : undefined;
  const board = boardLabel(job?.source);
  const working = ["queued", "inspecting", "filling"].includes(application.status);
  // The job board's own confirmation, taken after Submit (runner.ts captureConfirmation).
  const sentShot = sent ? application.events.findLast((event) => event.type === "screenshot" && /\/sent-\d+\.(png|jpg)$/.test(event.message ?? "")) : undefined;
  const receipt = sent
    ? buildReceipt({
        applicationId: application.id,
        from: (await db.profile.findUnique({ where: { userId: user.id }, select: { fullName: true } }))?.fullName || user.name || "You",
        company,
        role,
        source: job?.source,
        fields: application.fields,
        events: application.events,
        submittedAt: application.submittedAt,
        updatedAt: application.updatedAt,
      })
    : null;
  const address = (() => {
    try {
      return job?.applyUrl ? new URL(job.applyUrl).host + new URL(job.applyUrl).pathname : company;
    } catch {
      return company;
    }
  })();

  // The form as filled and the board's confirmation page, kept as proof.
  const shots =
    application.screenshotKey || sentShot?.message ? (
      <>
        {application.screenshotKey ? (
          <section aria-label="Screenshot" className="mt-8 flex flex-col gap-3">
            <Eyebrow as="h2">{sent ? "The form just before it was sent" : "The form as it was filled in"}</Eyebrow>
            <ScreenshotFrame src={`/api/files/${application.screenshotKey}`} alt="The filled application form" address={address} />
            {shot ? (
              <span className="type-meta text-muted-foreground">
                Taken at {clock(shot.createdAt, true)}
                {sent ? ", right before your agent pressed Submit." : "."}
              </span>
            ) : null}
            <a
              href={`/api/files/${application.screenshotKey}`}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "line", size: "md", className: "w-full rounded-field" })}
            >
              View full size
            </a>
          </section>
        ) : null}

        {sentShot?.message ? (
          <section aria-label="Confirmation" className="mt-8 flex flex-col gap-3">
            <Eyebrow as="h2">What the job board showed after Submit</Eyebrow>
            <ScreenshotFrame src={`/api/files/${sentShot.message}`} alt="The job board's confirmation page" address={address} />
            <span className="type-meta text-muted-foreground">Taken at {clock(sentShot.createdAt, true)}, right after it confirmed.</span>
            <a
              href={`/api/files/${sentShot.message}`}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "line", size: "md", className: "w-full rounded-field" })}
            >
              View full size
            </a>
          </section>
        ) : null}
      </>
    ) : null;

  return (
    <>
      <BackTopBar href="/applications" label="Application" backLabel="Back to applications" className="lg:hidden" />
      {/* Checks a small version endpoint and re-renders only on a change: every 3 s while the agent works, every 10 s
          while it waits for the user (that changes only when they answer). */}
      <AutoRefresh
        active={RUNNING.includes(application.status)}
        everyMs={application.status === "needs_input" ? 10_000 : 3000}
        versionUrl={`/api/applications/${application.id}?only=version`}
        version={applicationVersion(application.status, application.events.length)}
      />
      <div className="flex flex-col px-5 pb-10">
        <header className="flex flex-col gap-1.5 pt-3.5">
          <CompanyMark name={company} logoUrl={job?.company.logoUrl} size={56} />
          <h1 className="m-0 mt-2.5 type-heading">{role}</h1>
          <span className="type-body text-muted-foreground">
            {company}
            {job?.location ? ` · ${job.location}` : ""}
            {board ? ` · via ${board}` : ""}
          </span>
          <span className="mt-2 flex">
            <StatusPill kind={stopped ? "stop" : sent ? "ok" : "wait"}>
              {sent && application.submittedAt ? `Sent ${when(application.submittedAt)}` : statusMeta(application.status).label}
            </StatusPill>
          </span>
        </header>

        {working ? (
          <section aria-label="Where this stands" className="mt-5 flex flex-col gap-4">
            <AgentStatus text={STAGES[statusMeta(application.status).stage ?? 0]} detail="On it. You can close this." size={32} />
            <LiveSteps steps={liveSteps(application.events, application.status)} />
            <ApplicationActions id={application.id} status={application.status} company={company} look="panel" />
          </section>
        ) : !sent ? (
          <FailureCard
            expression={stopped ? "sad" : ["needs_input", "pending_verification"].includes(application.status) ? "think" : "idle"}
            headline={stopped ? "Didn't go through." : outcome.headline}
            text={stopped ? `${outcome.headline}. ${outcome.next ?? ""}`.trim() : outcome.next}
            actions={
              [...RUNNING, "pending_verification", "failed", "cancelled"].includes(application.status) ? (
                <ApplicationActions id={application.id} status={application.status} company={company} look="panel" />
              ) : undefined
            }
            note={application.status === "blocked" ? "Nothing was sent. Your agent held it back before opening the form." : undefined}
          />
        ) : receipt ? (
          <section aria-label="Your receipt" className="mt-5 flex flex-col gap-2.5">
            <Receipt receipt={receipt} />
            <p className="m-0 type-meta text-muted-foreground">Your receipt. Every answer below is exactly what the form got.</p>
          </section>
        ) : null}

        {/* On a large screen the question is answered here, beside the list, instead of in the sheet (design/desktop.html). */}
        {application.status === "needs_input" ? <NeedsInputDialog mode="inline" /> : null}

        {fromShare ? <ArrivalCard picksLeft={await todaysPicksLeft(user.id)} stopped={stopped} /> : null}

        {fields.length > 0 ? <TrustPanel className="mt-5" text={trustText(fields.map((field) => field.source))} counts={counts} /> : null}

        <section aria-label="Progress" className="mt-8">
          <Eyebrow as="h2" className="mb-3.5">
            The story
          </Eyebrow>
          <Timeline steps={story} />
        </section>

        <section aria-label="What was filled in" className="mt-6">
          <Eyebrow as="h2" className="mb-1.5">
            {sent ? "Everything that was sent" : stopped ? "Filled in before it stopped" : "Filled in so far"}
            {fields.length > 0 ? ` · ${fields.length} fields` : ""}
          </Eyebrow>
          {fields.length === 0 ? (
            <p className="m-0 py-3 text-sm text-muted-foreground">
              {sent ? "No field list was saved for this application." : "The list appears here once the form has been filled in and sent."}
            </p>
          ) : (
            <FieldList groups={groups} />
          )}
        </section>

        {sent && shots ? (
          // A sent application leads with its receipt; the screenshots stay as proof, one tap away (D8, replaces L3).
          <details className="group mt-8">
            <summary className="flex h-11 w-fit cursor-pointer list-none items-center gap-1.5 type-body font-semibold underline decoration-1 underline-offset-4 marker:hidden">
              See the form as sent
              <Icon name="chevronRight" size={16} className="transition-transform group-open:rotate-90" />
            </summary>
            {shots}
          </details>
        ) : (
          shots
        )}

        {failShot?.message ? (
          <section aria-label="Where it stopped" className="mt-8 flex flex-col gap-3">
            <Eyebrow as="h2">Where it stopped</Eyebrow>
            <ScreenshotFrame src={`/api/files/${failShot.message}`} alt="The page when the application stopped" address={address} />
            <span className="type-meta text-muted-foreground">What your agent saw at {clock(failShot.createdAt, true)}.</span>
          </section>
        ) : null}

        {job?.applyUrl ? (
          <a
            href={job.applyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-6 flex h-12 items-center gap-2 self-start type-body font-semibold text-foreground underline decoration-1 underline-offset-4"
          >
            Open the original posting
            <Icon name="external" size={16} />
          </a>
        ) : null}

        {debug ? (
        <details className="group mt-4 rounded-card border border-line bg-surface">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 type-body font-semibold marker:hidden">
            Technical details
            <span className="type-meta font-normal text-muted-foreground group-open:hidden">for debugging</span>
          </summary>
          <div className="flex flex-col gap-3 px-4 pb-4">
            {application.error ? <p className="m-0 type-meta break-words text-muted-foreground">Raw error: {application.error}</p> : null}
            <ol className="m-0 flex list-none flex-col gap-1.5 p-0 type-meta">
              {application.events
                .filter((event) => event.type !== "fill")
                .map((event) => (
                  <li key={event.id} className="flex gap-2">
                    <span className="w-16 shrink-0 text-muted-foreground tabular-nums">{clock(event.createdAt, true)}</span>
                    <span className="w-24 shrink-0 font-semibold">{EVENT_LABEL[event.type] ?? event.type}</span>
                    <span className="break-words text-muted-foreground">
                      {event.rule ? `${event.rule}: ` : ""}
                      {event.message}
                    </span>
                  </li>
                ))}
            </ol>
          </div>
        </details>
        ) : null}
      </div>
    </>
  );
}
