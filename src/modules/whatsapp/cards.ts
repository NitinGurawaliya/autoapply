import type { ReplyButton } from "./client";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.1 item 5; design/whatsapp.html, "One day's chat"): the job as a WhatsApp message.
 * Pure: a job in, text and buttons out. Layout, from the drawn card:
 *
 *   *Company*
 *   *Role*
 *   Place. 2+ years.
 *   Strong fit.
 *
 *   One line on why it fits.            footer: "1 of 4"      buttons: Apply, Skip, More
 *
 * The match is in words (Strong fit, Good fit, Stretch), never a number. Each button's id carries the job id, so a tap made
 * hours later is still about that job. No emoji. Company, role and the why line are plain text: WhatsApp's `*` `_` `~` in
 * them would turn the layout into bold or strike-through, so they are dropped.
 */

export type CardJob = {
  id: string;
  title: string;
  company: string;
  location: string;
  /** "remote", "hybrid", "onsite" or "" (FeedJob.remoteType). */
  remoteType?: string;
  /** The years the job asks for (FeedJob.requiredYears); null when it says none. */
  requiredYears: number | null;
  tier: "strong" | "good" | "stretch" | null;
  /** The feed's "Why it fits" line. */
  reason: string;
};

export type Card = { text: string; footer?: string; buttons: ReplyButton[] };

/** WhatsApp's `*bold*`, `_italic_`, `~strike~` and backticks out of text we did not write, and one line. */
export function plain(value: string | null | undefined, max = 120) {
  const text = (value ?? "").replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

const TIER_WORDS = { strong: "Strong fit.", good: "Good fit.", stretch: "Stretch." } as const;

/** What a button id looks like: `apply:<jobId>`, `skip:<jobId>`, `more:<jobId>`. */
export const buttonId = {
  apply: (jobId: string) => `apply:${jobId}`,
  skip: (jobId: string) => `skip:${jobId}`,
  more: (jobId: string) => `more:${jobId}`,
};

export function parseButtonId(payload: string | undefined | null): { action: "apply" | "skip" | "more"; jobId: string } | null {
  const match = /^(apply|skip|more):(.+)$/.exec(payload ?? "");
  return match ? { action: match[1] as "apply" | "skip" | "more", jobId: match[2] } : null;
}

/** The place and the years on one line: "Bengaluru. 2+ years." */
function placeLine(job: CardJob) {
  const place = plain(job.location, 60) || (job.remoteType === "remote" ? "Remote" : "");
  const years = job.requiredYears && job.requiredYears > 0 ? `${Math.round(job.requiredYears)}+ years` : "";
  return [place, years].filter(Boolean).map((part) => `${part.replace(/\.$/, "")}.`).join(" ");
}

/** The card for one job; `position` ("1 of 4") goes in the footer. */
export function jobCard(job: CardJob, position?: { at: number; of: number }): Card {
  const lines = [`*${plain(job.company, 60)}*`, `*${plain(job.title, 90)}*`, placeLine(job), job.tier ? TIER_WORDS[job.tier] : ""].filter(Boolean);
  const why = plain(job.reason, 240);
  // WhatsApp's body limit is 1024 characters; the parts above are bounded, so this only guards the sum.
  const text = `${lines.join("\n")}${why ? `\n\n${why}` : ""}`.slice(0, 1000);
  return {
    text,
    ...(position ? { footer: `${position.at + 1} of ${position.of}` } : {}),
    buttons: [
      { id: buttonId.apply(job.id), title: "Apply" },
      { id: buttonId.skip(job.id), title: "Skip" },
      { id: buttonId.more(job.id), title: "More" },
    ],
  };
}

/** The template's two variables, as text: jobs in today's set, and released and not yet swiped (Y1 page, template 1). */
export const digestParams = (total: number, ready: number): [string, string] => [String(total), String(ready)];
