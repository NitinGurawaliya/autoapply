import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { mockFormEnabled } from "@/lib/mock-gate";

/** Switched off (production): a real 404 status, not a "not found" page answered with 200 (16 Oct QA). */
export default function MockLayout({ children }: { children: ReactNode }) {
  if (!mockFormEnabled()) notFound();
  return children;
}
