import { SITES } from "@/modules/sources/sites";

/**
 * Which signed-in portals are switched on (docs/hirist/TDD.md 4.5): one set of env names per site, so a new portal is
 * one more entry in SITES and its three switches, not another hard-coded list.
 *
 *   feed    ENABLE_<SITE>=1                       its jobs show to users who connected it, and connecting is offered
 *   apply   ENABLE_<SITE>=1 and ENABLE_<SITE>_APPLY=1   a right swipe applies on it through the user's own account
 *   reader  <SITE>_READER=1                        this process works the shared reader for it (K14)
 */
export type SiteFlag = "feed" | "apply" | "reader";
type Env = Record<string, string | undefined>;

export function siteOn(site: string, flag: SiteFlag, env: Env = process.env): boolean {
  const name = site.toUpperCase();
  if (flag === "feed") return env[`ENABLE_${name}`] === "1";
  if (flag === "apply") return env[`ENABLE_${name}`] === "1" && env[`ENABLE_${name}_APPLY`] === "1";
  return env[`${name}_READER`] === "1";
}

/** Every site with the switch on, in SITES order. */
export function sitesOn(flag: SiteFlag, env: Env = process.env): string[] {
  return SITES.filter((site) => siteOn(site, flag, env));
}

/**
 * Whether users are offered the site: its card on Account and its connect. Naukri predates the switch and is always
 * offered; every later site (Hirist) only with ENABLE_<SITE>=1, so a site built but not switched on shows nothing.
 */
export function siteListed(site: string, env: Env = process.env): boolean {
  return site === "naukri" || siteOn(site, "feed", env);
}

/**
 * Sites with no read through a user's own account at all (Hirist, K17: its jobs come from the shared reader only; Foundit,
 * F4: a connection for applying, docs/foundit/TDD.md 13). A user's connection there is for applying; no run, no tick and
 * no "Find jobs now" reads with it.
 */
// LinkedIn (L3): its jobs come from the user's Easy Apply searches by script for now, not the run loop.
const READER_ONLY: readonly string[] = ["hirist", "foundit", "linkedin"];
export function readerOnly(site: string): boolean {
  return READER_ONLY.includes(site);
}

/** Whether a user's account does not read the site's jobs on request or on a timer: reader-only, or its shared reader is on. */
export function userReadOff(site: string, env: Env = process.env): boolean {
  return readerOnly(site) || siteOn(site, "reader", env);
}
