import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Screen } from "@/components/patterns/layout";
import { getCurrentUser } from "@/lib/auth";
import { HUB_MIN_JOBS, hubParams } from "@/lib/search-hubs";
import { parseSearchParams, type SearchParams } from "@/lib/search-url";
import { hubCountKey, hubCounts } from "@/modules/jobs/search";
import { List, titleOf } from "../list";

type Query = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ hub: string }>; searchParams: Promise<Query> };

/**
 * The landing page's filters, and what the address adds (experience, a page, the order): words and a company are not
 * part of a landing page, and its role, field and city come from the address alone.
 */
function paramsOf(hub: string, query: Query): { base: SearchParams; params: SearchParams } | null {
  const base = hubParams(hub);
  if (!base) return null;
  const extra = parseSearchParams(query);
  return { base, params: { ...extra, q: "", employer: "", role: base.role, field: base.field, cities: base.cities } };
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ hub }, query] = await Promise.all([params, searchParams]);
  const found = paramsOf(hub, query);
  if (!found) return {};
  const title = titleOf(found.base, null);
  const count = (await hubCounts()).get(hubCountKey(found.base)) ?? 0;
  // Indexed: the plain landing page with enough jobs. A variant (experience, page 2) points to it and is not indexed.
  const plain = Object.keys(query).length === 0;
  return {
    title: `${title} | Wingman`,
    description: `${count > 0 ? `${count.toLocaleString("en-IN")} open` : "Open"} ${title.replace(/^(\S+)/, (word) => (/[A-Z]/.test(word.slice(1)) ? word : word.toLowerCase()))}, from company career pages and job boards, read every day. Upload your resume once and your agent applies for you.`,
    alternates: { canonical: `/search/${hub}` },
    robots: plain && count >= HUB_MIN_JOBS ? { index: true, follow: true } : { index: false, follow: true },
  };
}

/** /search/[hub] (Phase Q6, TDD 4.5): a role or field and/or a city at its own address, the search list with those set. */
export default async function SearchHubRoute({ params, searchParams }: Props) {
  const [{ hub }, query, user] = await Promise.all([params, searchParams, getCurrentUser()]);
  const found = paramsOf(hub, query);
  if (!found) notFound();
  return (
    <Screen className="px-5 pb-10 lg:max-w-270 lg:pb-16">
      <List params={found.params} user={user} hub={hub} />
    </Screen>
  );
}
