import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { existsSync } from "node:fs";
import path from "node:path";
import { JsonLd } from "@/components/patterns/json-ld";
import { SiteFooter, SiteHeader, Starts, Ticks, Wrap } from "@/components/site/chrome";
import { Hello, HeroScene, type DeckCard } from "@/components/site/hero-deck";
import { StartsMood } from "@/components/site/motion";
import { Boards, Close, Demo, Features, Hiring, HowItWorks, InCharge, Numbers, PhotoCredit, Questions, WhatsAppSection } from "@/components/site/landing";
import { daysSince, postedLabel } from "@/lib/job-facts";
import { absoluteUrl } from "@/lib/job-slug";
import { WHATSAPP_QR_FOR, whatsappDisplay, whatsappStartUrl } from "@/lib/site";
import { letterCounts, topEmployers } from "@/modules/jobs/employer-pages";
import { deckJobs, landingStats } from "@/modules/landing";

// "/" for a signed-out visitor (design/journey.html Landing, docs/tasks/12-journey.md D3; first built in L1). The proxy sends a signed-in user to
// the feed or to onboarding before this renders. Everything counted here is read from our own tables and kept for
// ten minutes, so a busy page costs the database five small queries every ten minutes, not every visit.

export const dynamic = "force-dynamic";

const TITLE = "Wingman: stop filling job forms, just swipe right";
const DESCRIPTION = "Upload your resume once, or send it on WhatsApp. Wingman fills in each company's application form and sends it. You only pick the jobs.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: absoluteUrl("/") },
  robots: { index: true, follow: true },
  openGraph: { title: TITLE, description: DESCRIPTION, url: absoluteUrl("/"), siteName: "Wingman", type: "website" },
};

const experienceLabel = (years: number | null) => (years == null ? "Years not stated" : years <= 0 ? "Fresher" : `${years}+ yrs`);

const landingData = unstable_cache(
  async () => {
    const [stats, deck, letters, employers] = await Promise.all([landingStats(), deckJobs(6), letterCounts(), topEmployers(8)]);
    const cards: DeckCard[] = deck.map((job) => ({ id: job.id, title: job.title, company: job.company, logoUrl: job.logoUrl, location: job.location.charAt(0).toUpperCase() + job.location.slice(1), experience: experienceLabel(job.experienceMin), posted: postedLabel(daysSince(job.postedAt)) }));
    return { stats, cards, employers, companies: letters.reduce((sum, row) => sum + row.count, 0) };
  },
  ["landing-page-v5"],
  { revalidate: 600 },
);

export default async function LandingPage() {
  const { stats, cards, employers, companies } = await landingData();
  const minutes = Math.max(1, Math.round((stats.medianSeconds ?? 180) / 60));
  const count = (n: number) => n.toLocaleString("en-IN");
  // The scan code is a file drawn for one link (lib/site.ts): shown only while it is there and still the right one.
  const qr = whatsappStartUrl() === WHATSAPP_QR_FOR && existsSync(path.join(process.cwd(), "public", "whatsapp-qr.svg"));

  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "Wingman",
          url: absoluteUrl("/"),
          description: DESCRIPTION,
        }}
      />
      <SiteHeader />
      <main className="overflow-x-clip bg-background text-foreground">
        <Wrap>
          <StartsMood className="pt-16 text-center">
            <Hello />
            <h1 className="mx-auto mt-6 mb-5 max-w-245 type-banner">
              You&apos;ve typed your name into <em className="text-primary not-italic">enough</em> job forms.
            </h1>
            <p className="mx-auto mt-0 mb-7 max-w-150 text-[clamp(1.0625rem,1.6vw,1.25rem)] opacity-80">
              Swipe right on a job. I fill the company&apos;s own form, every field, from your resume and your answers, and press Submit. Job boards can keep their 40-field forms.
            </p>
            <Starts />
            <Ticks />
            <HeroScene jobs={cards} />
          </StartsMood>
        </Wrap>
        <Numbers
          items={[
            { value: count(stats.sent), label: "applications sent" },
            { value: count(stats.openJobs), label: "open jobs right now" },
            { value: `${minutes} min`, label: "for one application. My time, not yours." },
            { value: count(companies), label: "companies hiring" },
          ]}
        />
        <Wrap>
          <Boards />
          <Demo />
          <HowItWorks minutes={minutes} />
          <WhatsAppSection number={whatsappDisplay()} qr={qr} />
          <Features />
        </Wrap>
        <InCharge />
        <Wrap>
          <Hiring employers={employers} openJobs={stats.openJobs} companies={companies} />
          <Questions />
        </Wrap>
        <Close />
        <SiteFooter />
        <PhotoCredit />
      </main>
    </>
  );
}
