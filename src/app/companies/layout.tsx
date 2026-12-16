import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { companyPagesEnabled } from "@/lib/company-pages-gate";

/** Switched off, these pages are a real 404. */
export default function PublicLayout({ children }: { children: ReactNode }) {
  if (!companyPagesEnabled()) notFound();
  return children;
}
