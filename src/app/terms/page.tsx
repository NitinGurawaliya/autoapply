import type { Metadata } from "next";
import { LegalPage } from "@/components/site/legal-page";
import { absoluteUrl } from "@/lib/job-slug";

// /terms: content/legal/terms.md.
export const metadata: Metadata = {
  title: "Terms | Wingman",
  description: "The terms for using Wingman on the web and on WhatsApp.",
  alternates: { canonical: absoluteUrl("/terms") },
  robots: { index: true, follow: true },
};

export default function TermsPage() {
  return <LegalPage name="terms" />;
}
