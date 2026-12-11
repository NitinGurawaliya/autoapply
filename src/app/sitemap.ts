import type { MetadataRoute } from "next";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { allPosts } from "@/lib/content";
import { absoluteUrl, jobPath } from "@/lib/job-slug";
import { allHubs, HUB_MIN_JOBS } from "@/lib/search-hubs";
import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { shareLinksEnabled } from "@/lib/share-gate";
import { hubCountKey, hubCounts } from "@/modules/jobs/search";
import { indexableJobCount, LETTERS, SITEMAP_JOBS_PER_FILE, sitemapEmployers, sitemapJobs } from "@/modules/jobs/employer-pages";

// Phase W7 (docs/employers/TDD.md 4.2). Sitemap 0: /companies, the letters and every listed employer. Sitemaps 1 to n:
// the open jobs whose pages carry JobPosting data, 45,000 to a file (Google's limit is 50,000). They are served at
// /sitemap/<id>.xml and named in robots.txt. Nothing while the company pages are switched off. Search (Q6, docs/search/TDD.md
// 4.5): /search and every landing page with enough jobs, in sitemap 0, while the search pages are on.
export const dynamic = "force-dynamic";

export async function generateSitemaps() {
  const jobs = companyPagesEnabled() && shareLinksEnabled() ? await indexableJobCount() : 0;
  return Array.from({ length: 1 + Math.ceil(jobs / SITEMAP_JOBS_PER_FILE) }, (_, id) => ({ id }));
}

async function searchUrls(): Promise<MetadataRoute.Sitemap> {
  if (!searchPagesEnabled()) return [];
  const counts = await hubCounts();
  const hubs = allHubs().filter(({ params }) => (counts.get(hubCountKey(params)) ?? 0) >= HUB_MIN_JOBS);
  return [{ url: absoluteUrl("/search") }, ...hubs.map(({ hub }) => ({ url: absoluteUrl(`/search/${hub}`) }))];
}

export default async function sitemap(props: { id: Promise<string> }): Promise<MetadataRoute.Sitemap> {
  const id = Number(await props.id);
  // The public site (L1): the landing page, the blog and its posts, the legal pages. Always listed, in sitemap 0.
  const site: MetadataRoute.Sitemap = [
    { url: absoluteUrl("/") },
    { url: absoluteUrl("/blog") },
    ...allPosts().map((post) => ({ url: absoluteUrl(`/blog/${post.slug}`), lastModified: post.date })),
    { url: absoluteUrl("/privacy") },
    { url: absoluteUrl("/terms") },
    ...(id === 0 ? await searchUrls() : []),
  ];
  if (!companyPagesEnabled()) return id === 0 ? site : [];
  if (id === 0) {
    const employers = await sitemapEmployers();
    return [
      ...site,
      { url: absoluteUrl("/companies") },
      ...[...LETTERS, "0"].map((letter) => ({ url: absoluteUrl(`/companies/browse/${letter}`) })),
      ...employers.map((employer) => ({ url: absoluteUrl(`/companies/${employer.slug}`), lastModified: employer.updatedAt })),
    ];
  }
  if (!shareLinksEnabled() || !Number.isInteger(id) || id < 1) return [];
  const jobs = await sitemapJobs(id - 1);
  return jobs.map((job) => ({ url: absoluteUrl(jobPath({ id: job.id, title: job.title, company: { name: job.companyName } })), lastModified: job.fetchedAt }));
}
