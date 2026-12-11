import type { Metadata } from "next";
import Link from "next/link";
import { Screen } from "@/components/patterns/layout";
import { PublicNav } from "@/components/site/public-nav";
import { getCurrentUser } from "@/lib/auth";
import { absoluteUrl } from "@/lib/job-slug";
import { directoryLetters, hiringMost } from "@/modules/jobs/employer-pages";
import { CompanyPalette } from "../company-palette";
import { DirectoryRows, HiringRow, JsonLd, LetterGrid } from "../parts";

export const metadata: Metadata = {
  title: "Companies hiring in India, A to Z | Wingman",
  description: "Every company hiring in India now, A to Z, with its open jobs. Upload your resume once and your agent applies for you.",
  alternates: { canonical: absoluteUrl("/companies") },
  robots: { index: true, follow: true },
};

/** /companies (design/companies-v2.html 5 and 8, C4): the company box, who is hiring the most, A to Z, more companies. */
export default async function CompaniesPage() {
  const [letters, top, user] = await Promise.all([directoryLetters(), hiringMost(18), getCurrentUser()]);
  const total = letters.reduce((sum, row) => sum + row.count, 0);
  return (
    <Screen className="px-5 pb-10 lg:max-w-270 lg:pb-16">
      <JsonLd data={{ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "Companies", item: absoluteUrl("/companies") }] }} />
      <PublicNav section="companies" signedIn={Boolean(user)} here="Companies" parent={null} />
      <div className="mt-2 flex flex-col gap-4 lg:mt-8 lg:flex-row lg:items-end lg:justify-between lg:gap-10">
        <h1 className="m-0 type-heading lg:type-hero">
          {total.toLocaleString("en-IN")} companies
          <span className="block font-medium text-muted-foreground">hiring in India</span>
        </h1>
        <CompanyPalette className="lg:max-w-115" />
      </div>
      {top.length > 0 ? (
        <section className="mt-8">
          <h2 className="m-0 type-section">Hiring the most</h2>
          <HiringRow rows={top.slice(0, 12)} />
        </section>
      ) : null}
      <section className="mt-6">
        <h2 className="m-0 type-section">Browse A to Z</h2>
        <LetterGrid counts={letters} />
      </section>
      {top.length > 12 ? (
        <section className="mt-8">
          <h2 className="m-0 type-section">Also hiring</h2>
          <DirectoryRows rows={top.slice(12)} className="mt-3" />
        </section>
      ) : null}
      <p className="m-0 mt-8 type-meta text-muted-foreground">
        Looking for a role, not a company?{" "}
        <Link href="/search" className="text-foreground underline decoration-1 underline-offset-4">
          Search all jobs
        </Link>
      </p>
    </Screen>
  );
}
