import type { ReactNode } from "react";
import Link from "next/link";
import { CompanyMark } from "@/components/ui/marks";
import { Cover, JobsStart, SectionHead, Starts, Ticks, WhatsAppStart } from "@/components/site/chrome";
import { DemoVideo, PhoneLoop } from "@/components/site/media";
import { BoardMarquee, CountUp, MoodFace, Reveal, StartsMood } from "@/components/site/motion";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { dateLabel, type Post } from "@/lib/content";
import type { EmployerRow } from "@/modules/jobs/employer-pages";

// The landing page's sections below the hero (design/journey.html Landing, D3), in the order the page shows them.
// Wingman speaks in the first person: his face and a line over every section head. The clips and pictures (L2) are
// made from placeholder data; the counts and companies are real. The two photos are from Unsplash (credited in Close).
// Section heads and cards rise in as they scroll into view (motion.tsx), cards 60 ms apart.

const count = (n: number) => n.toLocaleString("en-IN");

/** The four numbers, edge to edge under the hero; they count up when they come into view. */
export function Numbers({ items }: { items: Array<{ value: string; label: string }> }) {
  return (
    <dl className="m-0 grid grid-cols-2 gap-px border-y border-line bg-line lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="flex flex-col-reverse bg-background px-5 py-6.5">
          <dt className="type-body text-muted-foreground">{item.label}</dt>
          <dd className="m-0 type-score max-lg:text-[1.75rem]">
            <CountUp value={item.value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

// The nine boards it applies on, with each board's own icon (public/boards, from the board's website).
const BOARDS: Array<[string, string]> = [
  ["Greenhouse", "greenhouse.png"],
  ["Workday", "workday.png"],
  ["Naukri", "naukri.png"],
  ["Ashby", "ashby.png"],
  ["SmartRecruiters", "smartrecruiters.png"],
  ["Keka", "keka.svg"],
  ["Workable", "workable.svg"],
  ["Zoho Recruit", "zohorecruit.png"],
  ["Hirist", "hirist.png"],
];

export function Boards() {
  return (
    <section className="pt-11 text-center">
      <p className="m-0 mb-4.5 type-body text-muted-foreground">Nine job boards. Nine kinds of forms. I fill all of them.</p>
      <BoardMarquee boards={BOARDS} />
    </section>
  );
}

/** "Watch me apply": the demo right under the proof. */
export function Demo() {
  return (
    <section className="pt-27.5">
      <SectionHead center kick="Watch me apply" expression="read" title="From a job to Sent in 30 seconds. You type nothing." />
      <Reveal>
        <DemoVideo />
      </Reveal>
    </section>
  );
}

/** A phone's top, rising out of a step's panel: the still for step 1, in the frame the clips use. */
function PhoneStill({ src, alt }: { src: string; alt: string }) {
  return (
    <div className="relative aspect-[390/560] w-52.5 overflow-hidden rounded-t-4xl bg-background shadow-lift ring-7 ring-foreground">
      {/* eslint-disable-next-line @next/next/no-img-element -- a static still, already sized for the frame */}
      <img src={src} alt={alt} loading="lazy" className="block h-full w-full object-cover object-top" />
    </div>
  );
}

function Step({ n, time, title, children, art }: { n: number; time: string; title: string; children: ReactNode; art: ReactNode }) {
  return (
    <Reveal as="li" index={n - 1} className="overflow-hidden rounded-card bg-surface shadow-soft">
      <div className="flex h-90 items-end justify-center overflow-hidden bg-sunk pt-8.5">{art}</div>
      <div className="px-6 pt-5.5 pb-6.5">
        <span className="type-body text-muted-foreground">
          {n} · {time}
        </span>
        <h3 className="m-0 my-1.5 type-section lg:text-[1.4375rem]">{title}</h3>
        <p className="m-0 text-muted-foreground">{children}</p>
      </div>
    </Reveal>
  );
}

export function HowItWorks({ minutes }: { minutes: number }) {
  return (
    <section id="how" className="scroll-mt-24 pt-27.5">
      <SectionHead center kick="Here's the deal" expression="wink" title="Three steps. Two are yours." />
      <ol className="m-0 mt-12 grid list-none gap-5 p-0 lg:grid-cols-3">
        <Step n={1} time="About 2 minutes, once" title="Give me your resume" art={<PhoneStill src="/landing/phone-whatsapp.jpg" alt="Sending a resume to Wingman in a chat" />}>
          I read it and tell you what I found. Pay and notice period, you tell me once.
        </Step>
        <Step n={2} time="2 seconds a job" title="Swipe right on the ones you want" art={<PhoneLoop peek name="phone-swipe" label="The feed: a job card with its match, swiped right, and Sent" className="w-52.5" />}>
          Every card says why it fits you. Nothing goes to a company you didn&apos;t pick.
        </Step>
        <Step n={3} time={`About ${minutes} ${minutes === 1 ? "minute" : "minutes"}, without you`} title="I fill the form and send it" art={<PhoneLoop peek name="phone-apply" label="An application filling in: each answer with where it came from, then Sent" className="w-52.5" />}>
          On the company&apos;s own careers page. If a question truly needs you, I ask.
        </Step>
      </ol>
      <Reveal className="mt-7 flex flex-wrap items-center justify-between gap-5 rounded-panel bg-sunk px-7 py-6">
        <span className="flex flex-col">
          <span className="text-xl font-semibold tracking-tight">20 applications by hand is about 7 hours.</span>
          <span className="text-muted-foreground">With me it is 20 swipes. Free, 12 a day.</span>
        </span>
        <JobsStart />
      </Reveal>
    </section>
  );
}

/** "Or just text me": the phone playing the WhatsApp chat on ink, beside the way in. */
export function WhatsAppSection({ number, qr }: { number: string; qr: boolean }) {
  return (
    <section id="whatsapp" className="grid scroll-mt-24 items-center gap-15 pt-27.5 lg:grid-cols-2">
      <Reveal className="relative h-150 overflow-hidden rounded-card bg-inverse dark:bg-sunk">
        <PhoneLoop name="phone-whatsapp" label="A WhatsApp chat with Wingman: hi, a resume, a job card, Apply, and Sent" className="absolute top-13.5 left-1/2 z-1 w-70 -translate-x-1/2" />
      </Reveal>
      <div>
        <SectionHead kick="Or just text me" title="The whole thing works on WhatsApp." sub="Say hi, send your resume, answer three questions. Jobs arrive as cards; tap Apply." />
        <div className="mt-7 flex flex-wrap items-center gap-4.5">
          {qr ? (
            // The code is our own file, drawn for this link (lib/site.ts); a plain img keeps it crisp at any size.
            // eslint-disable-next-line @next/next/no-img-element
            <img src="/whatsapp-qr.svg" alt="Scan to open the chat on your phone" width={112} height={112} className="hidden size-28 flex-none rounded-control bg-white p-2 shadow-soft lg:block" />
          ) : null}
          <div className="flex flex-col gap-2">
            <WhatsAppStart className="h-13 self-start border-transparent bg-inverse px-6 text-base text-inverse-foreground" />
            <span className="type-body text-muted-foreground">{number}. No app, no sign-up.</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Feature({ index, title, children, picture, alt }: { index: number; title: string; children: ReactNode; picture: string; alt: string }) {
  return (
    <Reveal as="li" index={index} className="rounded-card bg-surface p-4.5 shadow-soft">
      <div className="h-55 overflow-hidden rounded-panel bg-sunk px-4.5 pt-4.5">
        {/* eslint-disable-next-line @next/next/no-img-element -- a static picture of the product, already sized for its box */}
        <img src={`/landing/${picture}`} alt={alt} loading="lazy" className="block w-full rounded-t-control shadow-lift" />
      </div>
      <h3 className="m-0 mx-1 mt-4.5 mb-1 text-xl font-semibold tracking-tight">{title}</h3>
      <p className="m-0 mx-1 mb-1.5 text-muted-foreground">{children}</p>
    </Reveal>
  );
}

export function Features() {
  return (
    <section className="pt-27.5">
      <SectionHead center kick="What I do for you" expression="happy" title="Type it once. Never again." />
      <ul className="m-0 mt-11 grid list-none gap-5 p-0 lg:grid-cols-3">
        <Feature index={0} title="Jobs that fit, with the reason" picture="still-feed-card.webp" alt="A job card in the feed: 86 match, what you have, what is missing and why it fits">
          A match number and one line on why. Roles that aren&apos;t yours are kept out.
        </Feature>
        <Feature index={1} title="Answer a question once" picture="still-form-filled.webp" alt="The recruiter's form filled in, each answer marked Resume, You, AI draft or Best guess">
          Reused when another form asks the same thing. Every answer shows where it came from.
        </Feature>
        <Feature index={2} title="One list of everything sent" picture="still-application-detail.webp" alt="An application after it was sent: every answer with where it came from, and the Sent check">
          Each application with its answers and a receipt of what was sent.
        </Feature>
      </ul>
    </section>
  );
}

/** A photo edge to edge under a section, darkened so white words read on it in both themes. */
function Photo({ src, position }: { src: string; position: string }) {
  return (
    <div
      aria-hidden="true"
      style={{ backgroundImage: `url(${src})`, backgroundPosition: position }}
      className="pointer-events-none absolute inset-0 bg-black bg-cover after:absolute after:inset-0 after:bg-black/55"
    />
  );
}

/** "You stay in charge": the three things it never does, on the take-off photo. */
export function InCharge() {
  const rules: Array<[string, string, string]> = [
    ["✓", "Only jobs you swiped right on", "No swipe, no application."],
    ["₹", "Your pay comes from you", "Pay and notice period are never guessed."],
    ["–", "Gender, caste, disability", '"Decline to answer", every time.'],
  ];
  return (
    <section className="relative mt-27.5 overflow-hidden pt-22.5 pb-17.5 text-white lg:pb-27.5">
      <Photo src="/landing/photo-takeoff.jpg" position="center 62%" />
      <div className="relative mx-auto box-border w-full max-w-295 px-5">
        <SectionHead kick="You stay in charge" expression="side" title="You see every answer I give." sub="And there are things I never do." />
        <ul className="m-0 mt-10 grid list-none gap-4 p-0 lg:grid-cols-3">
          {rules.map(([mark, title, sub], index) => (
            <Reveal as="li" key={title} index={index} className="rounded-panel bg-black/45 p-5.5 backdrop-blur-xs">
              <span aria-hidden="true" className="inline-flex size-5.5 items-center justify-center rounded-[50%] bg-white text-xs font-semibold text-black">
                {mark}
              </span>
              <span className="mt-3 mb-1 block text-lg font-semibold tracking-tight">{title}</span>
              <span className="text-white/70">{sub}</span>
            </Reveal>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function Hiring({ employers, openJobs, companies }: { employers: EmployerRow[]; openJobs: number; companies: number }) {
  if (employers.length === 0) return null;
  // The company pages are a 404 while switched off (lib/company-pages-gate.ts): then the tiles are not links, and the
  // "All companies" link is left out, as PublicNav does.
  const linked = companyPagesEnabled();
  const tile = "flex items-center gap-3 rounded-panel bg-surface p-3.5 shadow-soft";
  return (
    <section className="pt-25">
      <SectionHead center kick="Who's hiring" expression="wow" title={`${count(openJobs)} open jobs in India`} />
      <ul className="m-0 mt-9 grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-4">
        {employers.slice(0, 8).map((row, index) => (
          <Reveal as="li" key={row.slug} index={index}>
            {linked ? (
              <Link href={`/companies/${row.slug}`} className={`${tile} active:bg-sunk`}>
                <EmployerTile row={row} />
              </Link>
            ) : (
              <div className={tile}>
                <EmployerTile row={row} />
              </div>
            )}
          </Reveal>
        ))}
      </ul>
      {linked ? (
        <p className="m-0 mt-5 text-center">
          <Link href="/companies" className="type-body text-muted-foreground underline underline-offset-3 hover:text-foreground">
            All {count(companies)} companies
          </Link>
        </p>
      ) : null}
    </section>
  );
}

function EmployerTile({ row }: { row: EmployerRow }) {
  return (
    <>
      <CompanyMark name={row.name} logoUrl={row.logoUrl} size={40} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate leading-tight font-semibold" title={row.name}>
          {row.name}
        </span>
        <span className="type-meta text-muted-foreground">{count(row.openIndia)} open jobs</span>
      </span>
    </>
  );
}

const QUESTIONS: Array<[string, string]> = [
  ["Why the attitude about job boards?", "I don't mind the jobs. I mind the forms: the same name, email and resume, typed again on every one. So I type them, and you don't."],
  ["Is it free?", "Yes, 12 applications a day. Wingman Pro sends up to 120 a day for ₹100 a month."],
  ["Does it apply without asking me?", "Only to jobs you swiped right on. Nothing goes to a company you didn't pick."],
  ["What if a form asks something it doesn't know?", "Pay and notice period come from you, once. Anything else it works out shows as Best guess, with the reason, and you see it on the application."],
  ["Which job boards?", `${BOARDS.map(([name]) => name).slice(0, -1).join(", ")} and ${BOARDS[BOARDS.length - 1][0]}, on each company's own form.`],
  ["Will recruiters know an agent filled it in?", "The application arrives through the company's own form, like any other. The facts in it are yours: your resume and what you told us. It never applies more than three times at one company in a week."],
  ["Do I have to give you my Naukri password?", "No. You connect Naukri with your mobile number and the code Naukri texts you. We never ask for a password."],
  ["What happens to my resume?", "It's used to fill your forms and match jobs. You can delete everything from Account."],
  ["Can I do it all on WhatsApp?", "Nearly. Setting up, getting jobs, applying and answering a form's questions all work in the chat. Connecting Naukri and questions that need a file are done on the web, with the same number."],
];

export function Questions() {
  return (
    <section className="pt-27.5">
      <Reveal>
        <h2 className="m-0 text-center type-headline">Questions</h2>
      </Reveal>
      <Reveal className="mx-auto mt-10 max-w-190">
        {QUESTIONS.map(([question, answer], index) => (
          <details key={question} open={index === 0} className="group border-b border-line-strong py-4.5">
            <summary className="flex cursor-pointer list-none justify-between gap-3 text-lg font-semibold [&::-webkit-details-marker]:hidden">
              {question}
              <span aria-hidden="true" className="font-normal text-muted-foreground group-open:hidden">
                +
              </span>
              <span aria-hidden="true" className="hidden font-normal text-muted-foreground group-open:inline">
                –
              </span>
            </summary>
            <p className="m-0 mt-2 text-muted-foreground">{answer}</p>
          </details>
        ))}
      </Reveal>
    </section>
  );
}

/** The last word, on the window photo: Wingman's face (reacting to the buttons), the line, the two ways to start. */
export function Close() {
  return (
    <section className="relative mt-27.5 overflow-hidden py-27.5 text-center text-white lg:py-37.5">
      <Photo src="/landing/photo-window.jpg" position="center 55%" />
      <StartsMood className="relative mx-auto box-border w-full max-w-295 px-5">
        <Reveal className="mx-auto mb-6.5 flex w-fit rounded-card shadow-lift">
          <MoodFace size={80} rest="happy" />
        </Reveal>
        <h2 className="m-0 mb-5.5 type-banner">
          You find the job.
          <br />
          I&apos;ll do the forms.
        </h2>
        <Starts onPhoto />
        <Ticks className="text-white/85" />
      </StartsMood>
    </section>
  );
}

/** The photographers, under the footer. */
export function PhotoCredit() {
  return <p className="m-0 pb-7 text-center text-xs text-faint">Photos on Unsplash by Josue Isai Ramos Figueroa and Eva Darron.</p>;
}

export function PostCard({ post, ink = false }: { post: Post; ink?: boolean }) {
  return (
    <Link href={`/blog/${post.slug}`} className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
      <Cover words={post.cover} ink={ink} className="h-44" />
      <span className="flex flex-col p-5">
        <span className="type-meta text-muted-foreground">
          {post.topic}, {dateLabel(post.date)}
        </span>
        <span className="mt-1.5 mb-1.5 type-section">{post.title}</span>
        <span className="type-body text-muted-foreground">{post.description}</span>
      </span>
    </Link>
  );
}

