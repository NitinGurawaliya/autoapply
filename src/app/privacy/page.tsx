import type { Metadata } from "next";
import { LegalPage } from "@/components/site/legal-page";
import { absoluteUrl } from "@/lib/job-slug";

// /privacy: content/legal/privacy.md. The WhatsApp welcome message links here (docs/whatsapp-onboarding/TDD.md 5, W1).
export const metadata: Metadata = {
  title: "Privacy | Wingman",
  description: "What Wingman holds about you, what it does with it, who else sees it, and how to download or delete it.",
  alternates: { canonical: absoluteUrl("/privacy") },
  robots: { index: true, follow: true },
};

export default function PrivacyPage() {
  return <LegalPage name="privacy" />;
}
