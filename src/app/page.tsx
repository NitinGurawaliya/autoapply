import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { existsSync } from "node:fs";
import path from "node:path";
import { Wings } from "@/components/brand/logo";
import { JsonLd } from "@/components/patterns/json-ld";
import { Reassurances, SiteFooter, SiteHeader, Starts, StickyStart, Wrap } from "@/components/site/chrome";
import { HeroDeck, type DeckCard } from "@/components/site/hero-deck";
import { Boards, Demo, Features, FromTheBlog, Hiring, HowItWorks, InCharge, Numbers, Questions, WhatsAppSection } from "@/components/site/landing";
import { allPosts } from "@/lib/content";
import { daysSince, postedLabel } from "@/lib/job-facts";
import { absoluteUrl } from "@/lib/job-slug";
import { WHATSAPP_QR_FOR, whatsappDisplay, whatsappStartUrl } from "@/lib/site";
import { letterCounts, topEmployers } from "@/modules/jobs/employer-pages";
import { deckJobs, landingStats } from "@/modules/landing";

// "/" for a signed-out visitor (design/landing.html, docs/tasks/11-landing.md L1). The proxy sends a signed-in user to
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
    const [stats, deck, letters, employers] = await Promise.all([landingStats(), deckJobs(4), letterCounts(), topEmployers(8)]);
    const cards: DeckCard[] = deck.map((job) => ({ id: job.id, title: job.title, company: job.company, logoUrl: job.logoUrl, location: job.location.charAt(0).toUpperCase() + job.location.slice(1), experience: experienceLabel(job.experienceMin), posted: postedLabel(daysSince(job.postedAt)) }));
    return { stats, cards, employers, companies: letters.reduce((sum, row) => sum + row.count, 0) };
  },
  ["landing-page-v4"],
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
      <main className="bg-background text-foreground">
        <Wrap>
          <section className="grid items-center gap-10 pt-8 pb-14 lg:grid-cols-[minmax(0,1fr)_31rem] lg:pt-14 lg:pb-24">
            <div>
              <h1 className="m-0 type-banner">
                Stop filling job forms.
                <br />
                Just swipe right.
              </h1>
              <p className="m-0 mt-5 mb-7 max-w-110 type-body text-muted-foreground">
                Pick the jobs you like. Wingman fills in each company&apos;s own application form from your resume and sends it, in about {minutes} minutes.
              </p>
              <Starts />
              <Reassurances className="mt-4" />
              {stats.sent > 0 ? (
                <p className="m-0 mt-8 type-body text-muted-foreground">
                  <span className="font-semibold text-foreground">{count(stats.sent)} applications sent</span> to {count(stats.companies)} companies so far
                </p>
              ) : null}
            </div>
            <div className="relative py-6">
              <span aria-hidden="true" className="absolute top-0 -left-16 hidden text-sunk lg:block">
                <Wings size={620} />
              </span>
              {cards.length > 0 ? (
                <>
                  <p className="relative m-0 mb-4 text-center type-meta text-muted-foreground">Real jobs, open today. Try one.</p>
                  <HeroDeck jobs={cards} />
                </>
              ) : null}
            </div>
          </section>

          <Numbers
            items={[
              { value: count(stats.sent), label: "applications sent" },
              { value: count(stats.questions), label: "form questions answered" },
              { value: `${minutes} min`, label: "for one application, typically" },
              { value: count(stats.openJobs), label: "open jobs in India today" },
            ]}
          />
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
          <section className="relative overflow-hidden rounded-card bg-inverse px-6 py-12 text-inverse-foreground lg:px-16 lg:py-22">
            <span aria-hidden="true" className="absolute top-1/2 right-6 hidden -translate-y-1/2 text-inverse-foreground/10 lg:block">
              <Wings size={380} />
            </span>
            <h2 className="relative m-0 max-w-160 type-banner">Your next 20 applications, without the forms.</h2>
            <p className="relative m-0 mt-4 mb-6 type-section font-normal text-inverse-foreground/65">Upload a resume. Swipe. That&apos;s the whole job.</p>
            <div className="relative text-foreground">
              <Starts className="[&>div:last-child>span]:text-inverse-foreground/65 [&>div:last-child>a]:text-inverse-foreground" />
            </div>
            <Reassurances className="relative mt-4 text-inverse-foreground/65" />
          </section>
          <FromTheBlog posts={allPosts()} />
        </Wrap>
        <SiteFooter />
      </main>
      <StickyStart />
    </>
  );
}
