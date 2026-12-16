import type { MetadataRoute } from "next";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { absoluteUrl } from "@/lib/job-slug";
import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { shareLinksEnabled } from "@/lib/share-gate";
import { indexableJobCount, SITEMAP_JOBS_PER_FILE } from "@/modules/jobs/employer-pages";

// Phase W7 (docs/employers/TDD.md 4.2): the company, job and search pages are open to the search engines and to the link
// previews of a shared job; the app, the API and the mock forms to nobody. Every other crawler gets the landing page, the
// blog and the legal pages only (16 Dec: bots walking every company and job used up the host's compute). While a public
// surface is switched off, it is not listed.
export const dynamic = "force-dynamic";

const SEARCH_ENGINES = ["Googlebot", "Bingbot", "DuckDuckBot", "Applebot"];
const LINK_PREVIEWS = ["LinkedInBot", "Twitterbot", "facebookexternalhit", "WhatsApp", "TelegramBot", "Slackbot"];

export default async function robots(): Promise<MetadataRoute.Robots> {
  const companies = companyPagesEnabled();
  const jobs = shareLinksEnabled();
  const search = searchPagesEnabled();
  // The landing page, the blog and the legal pages are always open (L1); the app itself never is.
  const site = ["/$", "/blog", "/privacy", "/terms"];
  const app = ["/api/", "/feed", "/applications", "/account", "/answers", "/gaps", "/governance", "/jobs/", "/onboarding", "/mock", "/dev", "/sign-in"];
  const listed = [...(companies ? ["/companies"] : []), ...(jobs ? ["/j/"] : []), ...(search ? ["/search"] : [])];
  // A filter or a typed search is a view of a page, not a page: endless addresses, none of them indexed.
  const views = ["/search?", "/search/*?", "/companies/*?*q=", "/companies/*?*f=", "/companies/*?*view=", "/companies/*?*tab="];
  const files = companies ? 1 + (jobs ? Math.ceil((await indexableJobCount()) / SITEMAP_JOBS_PER_FILE) : 0) : 0;
  return {
    rules: [
      { userAgent: SEARCH_ENGINES, allow: [...site, ...listed], disallow: [...app, ...views] },
      { userAgent: LINK_PREVIEWS, allow: [...site, ...listed], disallow: app },
      { userAgent: "*", allow: site, disallow: [...app, "/companies", "/j/", "/search"] },
    ],
    sitemap: Array.from({ length: Math.max(1, files) }, (_, id) => absoluteUrl(`/sitemap/${id}.xml`)),
  };
}
