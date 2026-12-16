import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { redirect } from "next/navigation";
import { JsonLd } from "@/components/patterns/json-ld";
import { JobsStart, SiteFooter, SiteHeader, Wrap } from "@/components/site/chrome";
import { HeroScene } from "@/components/site/hero-deck";
import { StatusMark } from "@/components/ui/marks";
import { MoodFace, StartsMood } from "@/components/site/motion";
import { Boards, Close, Demo, Features, Hiring, HowItWorks, InCharge, Numbers, PhotoCredit, Questions, WhatsAppSection } from "@/components/site/landing";
import { getCurrentUser, homePath } from "@/lib/auth";
import { absoluteUrl } from "@/lib/job-slug";
import { WHATSAPP_QR_FOR, whatsappDisplay, whatsappStartUrl } from "@/lib/site";
import { letterCounts, topEmployers } from "@/modules/jobs/employer-pages";
import { landingStats } from "@/modules/landing";

// "/" for a signed-out visitor (design/journey.html Landing, docs/tasks/12-journey.md D3; first built in L1). A signed-in user is sent on to
// the feed or to onboarding. Everything counted here is read from our own tables and kept for
// ten minutes, so a busy page costs the database four small queries every ten minutes, not every visit.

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

const landingData = unstable_cache(
  async () => {
    const [stats, letters, employers] = await Promise.all([landingStats(), letterCounts(), topEmployers(8)]);
    return { stats, employers, companies: letters.reduce((sum, row) => sum + row.count, 0) };
  },
  ["landing-page-v6"],
  { revalidate: 600 },
);

export default async function LandingPage() {
  const user = await getCurrentUser();
  if (user) redirect(homePath(user));
  const { stats, employers, companies } = await landingData();
  const minutes = Math.max(1, Math.round((stats.medianSeconds ?? 180) / 60));
  const count = (n: number) => n.toLocaleString("en-IN");
  // The scan code (public/whatsapp-qr.svg) is a file drawn for one link (lib/site.ts): shown only while it is the right one.
  const qr = whatsappStartUrl() === WHATSAPP_QR_FOR;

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
          {/* The hero (owner, 12 Dec: shorter, sharper): one outcome in six words, one line on how, the one action, and
              the proof under it. Beside it on a wide screen, below it on a phone: applications leaving the phone. */}
          <StartsMood className="grid items-center gap-8 pt-6 pb-4 lg:min-h-[calc(100svh-4.5rem)] lg:grid-cols-[minmax(0,1fr)_35rem] lg:gap-10 lg:py-6">
            <div>
              <p className="m-0 mb-5 inline-flex items-center gap-2.5 type-body font-semibold">
                <MoodFace size={30} />
                Hi, I&apos;m Wingman. I do the job forms.
              </p>
              <h1 className="m-0 mb-5 max-w-160 type-banner">
                Swipe right. I <em className="text-primary not-italic">send</em> the application.
              </h1>
              <p className="m-0 mb-7 max-w-120 text-[clamp(1.0625rem,1.6vw,1.25rem)] opacity-80">
                Add your resume once. I fill each company&apos;s own form, every field, and press Submit.
              </p>
              <JobsStart />
              {stats.sent > 0 ? (
                <p className="m-0 mt-4 flex items-center gap-2 type-body text-muted-foreground">
                  <StatusMark kind="ok" size={22} />
                  <span>
                    <b className="font-semibold text-foreground">{count(stats.sent)} applications sent</b> to {count(stats.companies)} companies so far
                  </span>
                </p>
              ) : null}
            </div>
            <HeroScene />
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
