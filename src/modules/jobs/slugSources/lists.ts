/**
 * The open company lists discovery may import (Phase M, M3; docs/boards/TDD.md fact 16, owner 9 Nov: all of them).
 * Each is pinned to the version imported and carries its licence. Only lists we may use commercially are allowed (MIT,
 * CC BY with credit); a non-commercial list (CC BY-NC) is refused by name, so its slugs never reach discovery. We take
 * slugs and company names from these lists (facts), never job texts: every slug is checked on the board's own API.
 *
 * A list without such a licence passes only when the owner approved it by name (`ownerApproved`: who, when, what is
 * taken): the decision is the owner's and is recorded here, beside the list.
 */

export type SlugList = { name: string; licence: string; source: string; version: string; credit?: string; ownerApproved?: string };

const ALLOWED_LICENCES = new Set(["MIT", "CC-BY-4.0"]);

export const SLUG_LISTS: SlugList[] = [
  { name: "ats-scrapers", licence: "MIT", source: "https://github.com/kalil0321/ats-scrapers/tree/main/ats-companies", version: "6b44a1badc9bfbf5cf176f75265cc5729e520e99" },
  { name: "upstreamit", licence: "MIT", source: "https://github.com/ElliotGbaum/upstreamit/tree/main/data/slugs (*-live.txt)", version: "bbf926c83733c74b9c404dbbd6fa0921f43d47e9" },
  {
    name: "latmay",
    licence: "CC-BY-4.0",
    source: "https://huggingface.co/datasets/latmay/ats-career-page-urls",
    version: "e2e25e5fed3964ec6f2f90cee503ea490c5122aa",
    credit: "ATS career page URLs by latmay (Hugging Face), CC BY 4.0",
  },
  // Registered 17 Nov (M3: the planning's other MIT lists). Slugs only; openroles' Zoho names become both portal hosts.
  { name: "openroles", licence: "MIT", source: "https://github.com/datascry/openroles/tree/main/data/tenants", version: "8de53f077b3c3fcdfd556a107d1439c4a1cdfac7" },
  { name: "jobseek", licence: "MIT", source: "https://github.com/colophon-group/jobseek/blob/main/apps/crawler/data/boards.csv", version: "5fcebc679cf8bde9c9e04f1a2711f6f0a80c61e4" },
  { name: "open-ats-feed", licence: "MIT", source: "https://github.com/veresk06/open-ats-feed/tree/main/docs/data", version: "01b3908c8a8fe13bb4117cd2b2f7e2c7d489a108" },
  { name: "job-scraper", licence: "MIT", source: "https://github.com/chrisdothtml/job-scraper/blob/main/src/companies/seed.ts", version: "d016a7890346619f2b1999bd1b75a673c209a172" },
  // Owner's decision, 24 Nov: company names only (slugs guessed from each name, every one checked on the board's own
  // API); myjobb's slugs, URLs and job counts are not used. File naukri-companies.csv, 808 names, sha256 prefix below.
  {
    name: "myjobb-company-names",
    licence: "none",
    source: "myjobb.ai company pages (naukri-companies.csv from the owner)",
    version: "sha256:0ec7f58d2d1f0bc9",
    ownerApproved: "owner, 24 Nov 2026: names only",
  },
  // Owner's decision, 8 Dec: bangalorestartupmap.com is a friend's product and its owner gave full permission to read it.
  // Read live every day (startupMap.ts): only the job-board links on each company page; every board is checked on its
  // own API like any other list's.
  {
    name: "bangalorestartupmap",
    licence: "none",
    source: "https://www.bangalorestartupmap.com/sitemap.xml (company pages' job-board links)",
    version: "live",
    ownerApproved: "owner, 8 Dec 2026: full permission from the site's owner; board links only",
  },
  // Owner's decision, 8 Dec: startuparena.gg's Indian city maps (its robots.txt allows them; its terms have no scraping
  // clause). Company names only, read from the map pages (startupArena.ts); each name's board is guessed and checked on
  // the board's own API. Its company pages, /api/ and job data are not read.
  {
    name: "startuparena",
    licence: "none",
    source: "https://startuparena.gg/<city>/map for bangalore, mumbai, hyderabad, delhi, chennai, gurgaon",
    version: "live",
    ownerApproved: "owner, 8 Dec 2026: company names from the city maps",
  },
  // Owner's decision, 9 Dec: jobsinblr.in is a friend's site and its owner lets us read its API (jobsinblr.ts): company
  // names, the board each job came through and the board addresses in its apply links; never job texts. Every board is
  // checked on its own API.
  {
    name: "jobsinblr",
    licence: "none",
    source: "https://jobsinblr.in/api/v1/jobs (city hubs; one job's apply links per company board)",
    version: "live",
    ownerApproved: "owner, 9 Dec 2026: the site's owner permits reading its API; names and board addresses only",
  },
  // Owner's decision, 14 Dec: Indian startups that hire junior engineers, a fixed list (indiaStartups.ts/.json) from
  // the YC company directory (active, India) and public press lists of Indian startups. Company names, their websites'
  // domains and the job-board links those websites publish; never job texts. Every board is checked on its own API.
  {
    name: "indiastartups",
    licence: "none",
    source: "slugSources/indiaStartups.json (YC directory India via yc-oss.github.io/api, public startup lists, the startups' own careers pages)",
    version: "2026-12-14",
    ownerApproved: "owner, 14 Dec 2026: Indian startups hiring junior engineers, company names only",
  },
  // Known and refused: its data is non-commercial only.
  { name: "feashliaa", licence: "CC-BY-NC-4.0", source: "https://github.com/Feashliaa/job-board-aggregator", version: "-" },
];

/** The list a `--from list:<name>` names, when we may import it; throws for an unknown or non-commercial list. */
export function allowedList(name: string): SlugList {
  const list = SLUG_LISTS.find((item) => item.name === name);
  if (!list) throw new Error(`Unknown slug list "${name}": add it to slugSources/lists.ts with its licence first`);
  if (!ALLOWED_LICENCES.has(list.licence) && !list.ownerApproved) throw new Error(`Slug list "${name}" is ${list.licence}: not allowed (commercial use)`);
  return list;
}
