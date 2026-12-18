import type { Page } from "playwright";
import { adapterBoardOfHost } from "@/modules/jobs/boards";
import { fromSearch, NAUKRI_ORIGIN, searchUrl, withDetail } from "@/modules/jobs/fetchers/naukri";
import { fromSearch as hiristFromSearch, HIRIST_ORIGIN, HIRIST_PAGE_SIZE, planSearches as hiristPlan, searchUrl as hiristSearchUrl, withDetail as hiristWithDetail } from "@/modules/jobs/fetchers/hirist";
import type { BucketInput } from "@/modules/jobs/fetchers/naukriBuckets";
import type { SearchPage, SiteListing, SiteSearch } from "@/modules/jobs/fetchers/siteListing";
import { plannerOf } from "@/modules/jobs/fetchers/siteSearches";
import type { Site } from "@/modules/sources";
import { enterLoginCode as founditEnterCode, onSignedInPage as founditOnSignedInPage, sendLoginCode as founditSendCode, waitForSignIn as founditWaitForSignIn } from "./foundit";
import { hiristApply } from "./hiristApply";
import { enterLoginCode as linkedinEnterCode, onSignedInPage as linkedinOnSignedInPage, readPublicPage as linkedinReadPublic, sendLoginCode as linkedinSendCode, waitForSignIn as linkedinWaitForSignIn } from "./linkedin";
import { guestJobUrl, guestSearchUrl, LINKEDIN_GUEST_PAGE, LINKEDIN_PUBLIC_ORIGIN, parseGuestSearch, withGuestDetail } from "@/modules/jobs/fetchers/linkedinGuest";
import { enterLoginCode as hiristEnterCode, readJob as hiristReadJob, readSearch as hiristReadSearch, sendLoginCode as hiristSendCode, waitForSignIn as hiristWaitForSignIn } from "./hirist";
import { onSignedInPage, readJob, readSearch, waitForSignIn, type SignInResult } from "./naukri";
import { enterLoginCode, sendLoginCode, type OtpStep } from "./naukriOtp";
import { answer as naukriAnswer, ApplyWatch as NaukriWatch, pressApply as naukriPressApply, readJobPage as naukriReadJobPage, type NaukriStep } from "./naukriApply";
import type { PageRead, PageStop } from "./read";
import type { SiteApply } from "./siteApply";

export type { OtpStep } from "./naukriOtp";
export type { SignInResult } from "./naukri";

/** The site's signed-out reading (the shared reader, a user's own read). */
export type SiteReader = {
    /** The site's public front page, as a visitor opens it (signed out). */
    frontUrl: string;
    /** Listings a full search page holds: a page with fewer is the last. */
    pageSize: number;
    /** A search as the site's own search page URL; `kind` company asks for one company's jobs. */
    searchUrl(search: SiteSearch, page: number, jobAge: number, kind: "search" | "company"): string;
    /** The site's own search page, and the listings its own script fetched. */
    readSearch(page: Page, url: string): Promise<PageRead>;
    /** The site's own job page, and the posting its own script fetched. */
    readJob(page: Page, url: string, jobId: string): Promise<PageRead>;
    parseSearch(json: unknown): SearchPage;
    parseDetail(listing: SiteListing, json: unknown): SiteListing;
    /** A failed read that only means the search found nothing (Naukri answers 400). */
    emptySearch(read: { stop: PageStop; detail: string }): boolean;
    /** A user's searches, field first, at most `limit`. */
    searchesFor(input: BucketInput, limit: number): SiteSearch[];
};

/**
 * One driver per signed-in portal (docs/hirist/TDD.md 4.1): what differs between Naukri and Hirist, behind one shape, so
 * the shared reader, a user's own read, the connect and the apply run loop stay one piece of code.
 */
export type SiteDriver = {
  site: Site;
  label: string;
  /** null while the site has no reader (Foundit, F4: a connection for applying only). */
  reader: SiteReader | null;
  login: {
    /**
     * What the user signs in with on the site's OTP page; "none" for a site with no code login (LinkedIn, L6): the user
     * signs in on the site's own page, streamed to them, and our number and code screens are never shown.
     */
    loginId: "mobile" | "mobile_or_email" | "none";
    waitForSignIn(page: Page, timeoutMs: number, cancelled: () => Promise<boolean>): Promise<SignInResult>;
    onSignedInPage(page: Page): boolean;
    sendCode(page: Page, loginId: string): Promise<OtpStep>;
    enterCode(page: Page, code: string): Promise<OtpStep>;
  };
  /** The site's own Apply for the run loop (runner.ts runOnSite); null while the site's adapter is not built. */
  apply: SiteApply | null;
};

const naukri: SiteDriver = {
  site: "naukri",
  label: "Naukri",
  reader: {
    frontUrl: `${NAUKRI_ORIGIN}/`,
    pageSize: 20,
    searchUrl: (search, page, jobAge) => searchUrl(search, page, jobAge),
    readSearch,
    readJob,
    parseSearch: (json) => fromSearch(json, adapterBoardOfHost),
    parseDetail: withDetail,
    // A search that finds nothing gets a client error from Naukri (27 Nov: "machine learning engineer" in remote, 1 year,
    // last 7 days answered 400): an empty search, not a failed one.
    emptySearch: (read) => read.stop === "error" && /answered (400|404)\b/.test(read.detail),
    searchesFor: plannerOf("naukri"),
  },
  login: { loginId: "mobile", waitForSignIn, onSignedInPage, sendCode: sendLoginCode, enterCode: enterLoginCode },
  apply: {
    maxQuestions: 15,
    readJobPage: naukriReadJobPage,
    newWatch: (page, externalId) => new NaukriWatch(page, externalId),
    pressApply: (page, watch) => naukriPressApply(page, watch as NaukriWatch),
    answer: (page, watch, step, value, asked) => naukriAnswer(page, watch as NaukriWatch, step as Extract<NaukriStep, { kind: "question" }>, value, asked),
  },
};

const hirist: SiteDriver = {
  site: "hirist",
  label: "Hirist",
  reader: {
    frontUrl: `${HIRIST_ORIGIN}/`,
    pageSize: HIRIST_PAGE_SIZE,
    // Hirist's search has no "last N days" filter: a page of jobs we already hold ends the bucket (reader.ts).
    searchUrl: (search, page, _jobAge, kind) => hiristSearchUrl(search, page, kind),
    readSearch: hiristReadSearch,
    readJob: hiristReadJob,
    parseSearch: (json) => hiristFromSearch(json, adapterBoardOfHost),
    parseDetail: (listing, json) => hiristWithDetail(listing, json, adapterBoardOfHost),
    // A search that finds nothing answers with an empty list, which is not a failed read.
    emptySearch: () => false,
    searchesFor: hiristPlan,
  },
  // Hirist has no per-user read (its jobs come from the shared reader), so there is no signed-in page to check.
  login: { loginId: "mobile_or_email", waitForSignIn: hiristWaitForSignIn, onSignedInPage: () => false, sendCode: hiristSendCode, enterCode: hiristEnterCode },
  apply: hiristApply,
};

// Foundit (F4, docs/foundit/TASKS.md#f4): the connect only. Its reader and its apply are later tasks (docs/foundit/TDD.md
// 7, 13.6); until then a Foundit apply is blocked as not built (runner.ts runOnSite).
const foundit: SiteDriver = {
  site: "foundit",
  label: "Foundit",
  reader: null,
  login: { loginId: "mobile", waitForSignIn: founditWaitForSignIn, onSignedInPage: founditOnSignedInPage, sendCode: founditSendCode, enterCode: founditEnterCode },
  apply: null,
};

// LinkedIn (L1-L2, docs/linkedin/TDD.md): Easy Apply by LinkedIn's own requests only (sites/linkedinDirect.ts, runner.ts
// runLinkedinDirect), no window path; its jobs come from the user's own Easy Apply searches (scripts/import-linkedin-search.ts).
// No phone-code login: the person signs in on LinkedIn's own page in the window (connect.ts, unstreamed).
const linkedin: SiteDriver = {
  site: "linkedin",
  label: "LinkedIn",
  // LinkedIn's public, signed-out job search, Easy Apply only (L5, docs/linkedin/TDD.md 10.1): the shared reader only.
  // A user's account is never read for jobs (readerOnly); it applies.
  reader: {
    // A tiny page of LinkedIn's own to open on (its search page is about 1 MB): the window moves address every few reads.
    frontUrl: `${LINKEDIN_PUBLIC_ORIGIN}/robots.txt`,
    pageSize: LINKEDIN_GUEST_PAGE,
    searchUrl: (search, page, jobAge) => guestSearchUrl(search, page, jobAge),
    readSearch: linkedinReadPublic,
    readJob: (page, _url, jobId) => linkedinReadPublic(page, guestJobUrl(jobId)),
    parseSearch: parseGuestSearch,
    parseDetail: (listing, json) => withGuestDetail(listing, json),
    // Past its last card the public search answers 400.
    emptySearch: (read) => read.stop === "error" && /answered (400|404)\b/.test(read.detail),
    searchesFor: plannerOf("linkedin"),
  },
  login: { loginId: "none", waitForSignIn: linkedinWaitForSignIn, onSignedInPage: linkedinOnSignedInPage, sendCode: linkedinSendCode, enterCode: linkedinEnterCode },
  apply: null,
};

const DRIVERS: Partial<Record<Site, SiteDriver>> = { naukri, hirist, foundit, linkedin };

export function driverOf(site: Site): SiteDriver {
  const driver = DRIVERS[site];
  if (!driver) throw new Error(`no driver for ${site} yet`);
  return driver;
}
