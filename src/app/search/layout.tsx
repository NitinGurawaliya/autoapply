import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { searchPagesEnabled } from "@/lib/search-pages-gate";

/** Switched off, these pages are a real 404. Here, not in the proxy: the proxy does not run for the public pages (proxy.ts). */
export default function PublicLayout({ children }: { children: ReactNode }) {
  if (!searchPagesEnabled()) notFound();
  return children;
}
