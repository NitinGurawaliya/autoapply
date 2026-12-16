import type { Metadata } from "next";
import SearchHubRoute, { generateMetadata as metadataOf } from "../page";

// The signed-out copy of a search landing page, built once and kept for a day (16 Dec: bots opening these pages used up the
// host's compute). next.config.ts sends a visitor with no session here; everyone else gets the page itself.
// force-static reads no cookies or headers, so nothing about a person can end up in the copy.
export const dynamic = "force-static";
export const revalidate = 86400;
export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ hub: string }> };
// No query, given here: Next reads a title's query before force-static applies, and that alone would stop the copy.
const searchParams = Promise.resolve({});

export function generateMetadata({ params }: Props): Promise<Metadata> {
  return metadataOf({ params, searchParams });
}

export default function SavedSearchHubRoute({ params }: Props) {
  return <SearchHubRoute params={params} searchParams={searchParams} />;
}
