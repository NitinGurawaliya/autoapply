import type { Metadata } from "next";
import SharePage, { generateMetadata as metadataOf } from "../page";

// The signed-out copy of a job page, built once and kept for a day (16 Dec: bots opening these pages used up the
// host's compute). next.config.ts sends a visitor with no session here; everyone else gets the page itself.
// force-static reads no cookies or headers, so nothing about a person can end up in the copy.
export const dynamic = "force-static";
export const revalidate = 86400;
export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };
// No query, given here: Next reads a title's query before force-static applies, and that alone would stop the copy.
const searchParams = Promise.resolve({});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const metadata = await metadataOf({ params, searchParams });
  // The card beside the page itself (../opengraph-image.tsx) is not picked up from here, so it is named.
  const card = { url: `/j/${(await params).slug}/opengraph-image`, width: 1200, height: 630, alt: "A job on Wingman" };
  return { ...metadata, openGraph: { ...metadata.openGraph, images: [card] }, twitter: { ...metadata.twitter, images: [card] } };
}

export default function SavedSharePage({ params }: Props) {
  return <SharePage params={params} searchParams={searchParams} />;
}
