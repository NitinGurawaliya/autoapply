/**
 * Job sites a user connects with their own account (Phase K, ARCHITECTURE 6.20, docs/naukri/TDD.md). Plain data, no
 * browser: the web app, the worker and browser.ts all read it.
 */

export const SITES = ["naukri", "hirist", "foundit", "linkedin"] as const;
export type Site = (typeof SITES)[number];

export type SiteInfo = {
  site: Site;
  label: string;
  /** The registrable domain whose cookies and storage make up the saved sign-in; nothing else is kept. */
  domain: string;
  /** Where the user signs in, in the visible window. */
  loginUrl: string;
  /** A page only a signed-in account sees; opening it signed out lands on the login page. */
  homeUrl: string;
  /**
   * The site has a text-code login we drive for the user (their number, then the code). False for LinkedIn (L6, owner
   * 19 Dec): the user signs in on the site's own page streamed to them, typing there themselves; nothing typed is kept.
   */
  codeLogin: boolean;
};

export const SITE_INFO: Record<Site, SiteInfo> = {
  naukri: {
    site: "naukri",
    label: "Naukri",
    domain: "naukri.com",
    loginUrl: "https://www.naukri.com/nlogin/login",
    homeUrl: "https://www.naukri.com/mnjuser/homepage",
    codeLogin: true,
  },
  // Hirist (K16-K19, docs/hirist/TDD.md): login and signed-in page confirmed in the connect task (K18); the reader (K17)
  // needs only the domain and the front page.
  hirist: {
    site: "hirist",
    label: "Hirist",
    domain: "hirist.com",
    loginUrl: "https://www.hirist.com/",
    homeUrl: "https://www.hirist.com/",
    codeLogin: true,
  },
  // Foundit (F4, docs/foundit/TASKS.md#f4): the connect only, for its applies (docs/foundit/TDD.md 13); no reader yet.
  // Its login page (signed out 200) and its profile, which sends a signed-out visitor to the login (read 14 Dec).
  foundit: {
    site: "foundit",
    label: "Foundit",
    domain: "foundit.in",
    loginUrl: "https://www.foundit.in/rio/login/seeker",
    homeUrl: "https://www.foundit.in/seeker/profile",
    codeLogin: true,
  },
  // LinkedIn (L1, docs/linkedin/TDD.md): Easy Apply through the user's own account. LinkedIn has no phone-code login, so
  // the person signs in themselves on LinkedIn's own login page in our window (owner, 18 Dec); its feed sends a
  // signed-out visitor to the login.
  linkedin: {
    site: "linkedin",
    label: "LinkedIn",
    domain: "linkedin.com",
    loginUrl: "https://www.linkedin.com/login",
    homeUrl: "https://www.linkedin.com/feed/",
    codeLogin: false,
  },
};

export function isSite(value: string): value is Site {
  return (SITES as readonly string[]).includes(value);
}

/** Whether a host belongs to the site's domain ("www.naukri.com", "login.naukri.com", ".naukri.com"). */
export function onSiteDomain(host: string, site: Site) {
  const domain = SITE_INFO[site].domain;
  const bare = host.replace(/^\./, "").toLowerCase();
  return bare === domain || bare.endsWith(`.${domain}`);
}

/** The storage key of a user's saved sign-in to a site (browser.ts keeps the ATS cookie jar apart from it). */
export function siteStateKey(userId: string, site: Site) {
  const owner = userId.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!owner) throw new Error("A saved sign-in needs an owner");
  return `browser-state/${owner}/${site}.json`;
}
