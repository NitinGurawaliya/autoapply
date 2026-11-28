import type { Page } from "playwright";
import type { FormField } from "../adapter";
import type { PageStop } from "./read";

/**
 * What a signed-in site's own Apply looks like to the runner (docs/hirist/TDD.md 4.4; runner.ts runOnSite): the same few
 * steps on every site, so the run loop, its rules and its statuses are written once. A site's adapter (naukriApply.ts,
 * hiristApply.ts) is the only Playwright code that presses anything on that site; whether an application was sent is read
 * from the site's own replies to its own page, never from page text alone.
 */

/** What the job page offers, signed in, before anything is pressed. */
export type JobPageState = "apply" | "company_site" | "already_applied" | "interest_only" | "expired" | "unknown";
export type JobPageRead = { kind: "state"; state: JobPageState } | { kind: "stop"; stop: PageStop; detail: string };

/** One question the site asks, as a form field for the answering chain (resolveForm); `skip` is its own "skip" wording. */
export type SiteQuestion = { field: FormField; skip: string | null };

export type SiteStep =
  | { kind: "question"; question: SiteQuestion; messages: number }
  | { kind: "sent"; evidence: string }
  | { kind: "company_site" }
  | { kind: "stopped"; stop: PageStop; detail: string }
  | { kind: "unclear"; detail: string };

/** Listens to the site's own replies from the moment Apply is pressed; stopped when the run ends. */
export type SiteWatch = { stop(): void };

export type SiteApply = {
  /** Most questions one run answers before it gives up (nothing is sent while a question is open). */
  maxQuestions: number;
  readJobPage(page: Page): Promise<JobPageRead>;
  newWatch(page: Page, externalId: string): SiteWatch;
  /** Presses the job page's Apply and says what came of it: sent, or the first question. */
  pressApply(page: Page, watch: SiteWatch): Promise<SiteStep>;
  /** Answers the question on screen (null: skip it) and says what came next. */
  answer(page: Page, watch: SiteWatch, step: Extract<SiteStep, { kind: "question" }>, value: string | null, asked: number): Promise<SiteStep>;
};
