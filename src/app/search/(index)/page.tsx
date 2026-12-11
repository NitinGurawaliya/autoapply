import type { Metadata } from "next";
import { Screen } from "@/components/patterns/layout";
import { getCurrentUser } from "@/lib/auth";
import { parseSearchParams } from "@/lib/search-url";
import { chosen, Front, List, titleOf } from "../list";

type Query = Record<string, string | string[] | undefined>;
type Props = { searchParams: Promise<Query> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const params = parseSearchParams(await searchParams);
  if (!chosen(params)) {
    return {
      title: "Jobs in India: open jobs from every company we read | Wingman",
      description: "Every open job in India we read, by field, city and company. Upload your resume once and your agent applies for you.",
      alternates: { canonical: "/search" },
    };
  }
  // A search is a view, not a page to index; the landing pages (/search/[hub], Q6) are the ones to index.
  return { title: `${titleOf(params, null)} | Wingman`, robots: { index: false, follow: true } };
}

/** /search (design/search.html, Phase Q4): the front page with nothing chosen, else the list. */
export default async function SearchPageRoute({ searchParams }: Props) {
  const [query, user] = await Promise.all([searchParams, getCurrentUser()]);
  const params = parseSearchParams(query);
  return (
    <Screen className="px-5 pb-10 lg:max-w-270 lg:pb-16">
      {chosen(params) ? <List params={params} user={user} /> : <Front signedIn={Boolean(user)} />}
    </Screen>
  );
}
