import { cookies } from "next/headers";

/**
 * The share-link funnel's visitor id (Phase U7): random, first-party, set when a job page's view is counted
 * (`app/api/share/view`), nothing derived from the person.
 */

export const VISITOR_COOKIE = "sa_vid";
export const VISITOR_MAX_AGE_S = 180 * 24 * 60 * 60;

export function newVisitorId() {
  return `v_${crypto.randomUUID().replace(/-/g, "")}`;
}

/** This request's visitor id, or null (server components, actions and route handlers). */
export async function visitorId(): Promise<string | null> {
  const value = (await cookies()).get(VISITOR_COOKIE)?.value ?? "";
  return /^v_[a-f0-9]{32}$/.test(value) ? value : null;
}

/** Whether a browser says it is a program: a crawler, a link preview, a script. Those that hide it are not caught here. */
export function isBot(userAgent: string | null | undefined): boolean {
  return !userAgent || /bot\b|bot\/|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|python|curl|wget|axios|node-fetch|go-http|java\//i.test(userAgent);
}
