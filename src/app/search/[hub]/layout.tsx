import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { hubParams } from "@/lib/search-hubs";

/**
 * Whether a landing page exists is settled here, above its loading screen: once a loading screen has started the
 * response its status is 200 whatever the page then does, and an address that is no hub must be a real 404.
 */
export default async function SearchHubLayout({ children, params }: { children: ReactNode; params: Promise<{ hub: string }> }) {
  if (!hubParams((await params).hub)) notFound();
  return children;
}
