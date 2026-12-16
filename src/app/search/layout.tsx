import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { searchPagesEnabled } from "@/lib/search-pages-gate";

/** Switched off, these pages are a real 404. */
export default function PublicLayout({ children }: { children: ReactNode }) {
  if (!searchPagesEnabled()) notFound();
  return children;
}
