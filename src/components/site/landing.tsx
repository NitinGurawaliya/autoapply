import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Wings } from "@/components/brand/logo";
import { buttonVariants } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";
import { CompanyMark, StatusMark } from "@/components/ui/marks";
import { SourceBadge } from "@/components/ui/source-badge";
import { Cover, ResumeStart, SectionHead, WhatsAppStart } from "@/components/site/chrome";
import { DemoVideo, PhoneLoop } from "@/components/site/media";
import { dateLabel, type Post } from "@/lib/content";
import type { EmployerRow } from "@/modules/jobs/employer-pages";

// The landing page's sections below the hero (design/landing.html, L1), in the order the page shows them. Cut back on
// 11 Dec (owner: "a lot of info at a few places"): each section says one thing, and the one action comes back once in
// the middle and once at the end. The clips and pictures (L2, 11 Dec) are made from placeholder data; the counts and
// companies are real.

const count = (n: number) => n.toLocaleString("en-IN");

export function Numbers({ items }: { items: Array<{ value: string; label: string }> }) {
  return (
    <dl className="m-0 grid grid-cols-2 border-y border-line-strong lg:grid-cols-4">
      {items.map((item, index) => (
        <div key={item.label} className={cn("flex flex-col-reverse py-5 pr-3 lg:py-7 lg:pr-6", index % 2 === 1 && "border-l border-line pl-4 lg:pl-6", index === 2 && "lg:border-l lg:border-line lg:pl-6", index > 1 && "border-t border-line lg:border-t-0")}>
          <dt className="type-body text-muted-foreground">{item.label}</dt>
          <dd className="m-0 type-score">{item.value}</dd>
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
    <section className="pt-10">
      <div className="mb-4 flex flex-col gap-0.5 lg:flex-row lg:items-baseline lg:justify-between">
        <h2 className="m-0 type-section">Applies on {BOARDS.length} job boards</h2>
        <span className="type-meta text-muted-foreground">On the company&apos;s own form, on each one</span>
      </div>
      <ul className="m-0 grid list-none grid-cols-3 gap-2.5 p-0 lg:grid-cols-9">
        {BOARDS.map(([name, file]) => (
          <li key={name} className="flex flex-col items-center gap-2.5 rounded-card border border-line bg-surface px-2 pt-4 pb-3.5 text-center type-meta font-medium">
            {/* eslint-disable-next-line @next/next/no-img-element -- a small static icon; next/image adds nothing here */}
            <img src={`/boards/${file}`} alt="" width={40} height={40} className="size-10 rounded-control object-contain" />
            {name}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "Watch it apply": the demo right under the proof. */
export function Demo() {
  return (
    <section className="pt-16 lg:pt-26">
      <SectionHead title="Watch it apply" sub="From a job to Sent, on the recruiter's own form. 30 seconds." />
      <DemoVideo />
    </section>
  );
}

/** A band with the one action again, between sections. */
function Again({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="mt-5 flex flex-col gap-5 rounded-card bg-sunk p-5 lg:flex-row lg:items-center lg:justify-between lg:px-7 lg:py-6">
      <span className="flex flex-col">
        <span className="type-section">{title}</span>
        <span className="type-meta text-muted-foreground">{sub}</span>
      </span>
      <ResumeStart />
    </div>
  );
}

function Panel({ step, time, title, children, art, phone = false }: { step: number; time: string; title: string; children: ReactNode; art: ReactNode; phone?: boolean }) {
  return (
    <li className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
      <div aria-hidden={phone ? undefined : true} className={cn("flex h-72 justify-center bg-sunk", phone ? "items-end px-6 pt-8" : "items-center p-6")}>
        {art}
      </div>
      <div className="p-6">
        <div className="flex items-center gap-2.5">
          <span className="flex size-7 items-center justify-center rounded-tag bg-inverse type-meta font-semibold text-inverse-foreground">{step}</span>
          <span className="type-meta text-muted-foreground">{time}</span>
        </div>
        <h3 className="m-0 mt-3.5 mb-2 type-heading">{title}</h3>
        <p className="m-0 type-body text-muted-foreground">{children}</p>
      </div>
    </li>
  );
}

const Mini = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn("w-full max-w-72 rounded-control bg-surface p-3.5 type-meta shadow-lift", className)}>{children}</div>;
const Fact = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-3 border-t border-line py-1.5">
    <span className="text-muted-foreground">{label}</span>
    <span className="font-medium">{value}</span>
  </div>
);

export function HowItWorks({ minutes }: { minutes: number }) {
  return (
    <section id="how" className="scroll-mt-24 py-16 lg:py-26">
      <SectionHead title="How it works" sub="Three steps. Only the first two are yours." />
      <ol className="m-0 mt-8 grid list-none gap-4 p-0 lg:mt-12 lg:grid-cols-3 lg:gap-5">
        <Panel
          step={1}
          time="2 minutes, once"
          title="Upload your resume"
          art={
            <Mini>
              <div className="mb-1 flex items-center gap-2.5 pb-2">
                <Icon name="file" size={20} className="text-muted-foreground" />
                <span className="flex flex-col">
                  <span className="font-medium">Resume.pdf</span>
                  <span className="text-muted-foreground">Read in a few seconds</span>
                </span>
              </div>
              <Fact label="Field" value="Security" />
              <Fact label="Experience" value="Under a year" />
              <Fact label="Top skills" value="Wireshark, OWASP +9" />
            </Mini>
          }
        >
          Check what we read, and tell us your pay and notice period once.
        </Panel>
        <Panel
          step={2}
          time="2 seconds a job"
          title="Swipe right on the ones you want"
          phone
          art={<PhoneLoop peek name="phone-swipe" label="The feed: a job card with its match, swiped right, and Sent" className="w-52" />}
        >
          Each card says why the job fits you. Nothing goes to a company you didn&apos;t pick.
        </Panel>
        <Panel
          step={3}
          time={`About ${minutes} minutes, without you`}
          title="The form gets filled and sent"
          phone
          art={<PhoneLoop peek name="phone-apply" label="An application filling in: each answer with where it came from, then Sent" className="w-52" />}
        >
          On the company&apos;s own careers page. If it truly needs you, it asks.
        </Panel>
      </ol>
      <Again title="20 applications by hand is about 7 hours." sub="With Wingman it is 20 swipes. Free for now." />
    </section>
  );
}

/** "Or do all of it on WhatsApp": the way in beside a phone playing the conversation, which shows the steps itself. */
export function WhatsAppSection({ number, qr }: { number: string; qr: boolean }) {
  return (
    <section id="whatsapp" className="grid scroll-mt-24 gap-8 pb-16 lg:grid-cols-2 lg:items-center lg:gap-20 lg:pb-26">
      <div>
        <SectionHead title="Or do all of it on WhatsApp" sub="Say hi, send your resume, answer 3 or 4 questions. Jobs arrive as cards you can apply to." />
        <div className="mt-8 flex items-center gap-5">
          {qr ? (
            // The code is our own file, drawn for this link (lib/site.ts); a plain img keeps it crisp at any size.
            // eslint-disable-next-line @next/next/no-img-element
            <img src="/whatsapp-qr.svg" alt="Scan to open the chat on your phone" width={112} height={112} className="hidden size-28 flex-none rounded-control border border-line bg-white p-2 lg:block" />
          ) : null}
          <div className="flex flex-1 flex-col gap-2.5 lg:flex-none">
            <WhatsAppStart lead />
            <span className="type-meta text-muted-foreground">{number}. No app, no sign-up.</span>
          </div>
        </div>
      </div>
      <PhoneLoop name="phone-whatsapp" label="A WhatsApp chat with Wingman: hi, a resume, a job card, Apply, and Sent" className="mx-auto w-full max-w-72 lg:mr-0 lg:ml-auto" />
    </section>
  );
}

function Feature({ title, children, picture, alt }: { title: string; children: ReactNode; picture: string; alt: string }) {
  return (
    <li className="rounded-card border border-line bg-surface p-5 lg:p-6">
      <div className="mb-5 h-52 overflow-hidden rounded-control bg-sunk px-5 pt-5">
        {/* eslint-disable-next-line @next/next/no-img-element -- a static picture of the product, already sized for its box */}
        <img src={`/landing/${picture}`} alt={alt} loading="lazy" className="block w-full rounded-t-control object-cover object-top shadow-lift" />
      </div>
      <h3 className="m-0 mb-1.5 type-section">{title}</h3>
      <p className="m-0 type-body text-muted-foreground">{children}</p>
    </li>
  );
}

export function Features() {
  return (
    <section className="pb-16 lg:pb-26">
      <SectionHead title="What it does for you" />
      <ul className="m-0 mt-8 grid list-none gap-3 p-0 lg:mt-10 lg:grid-cols-3 lg:gap-5">
        <Feature
          title="Jobs that fit, with the reason"
          picture="still-feed-card.webp"
          alt="A job card in the feed: 86 match, what you have, what is missing and why it fits"
        >
          A match number and one line on why. Roles that aren&apos;t yours are kept out.
        </Feature>
        <Feature
          title="Answer a question once"
          picture="still-form-filled.webp"
          alt="The recruiter's form filled in, each answer marked Resume, You, AI draft or Best guess"
        >
          Reused when another form asks the same thing. Every answer shows where it came from.
        </Feature>
        <Feature
          title="One list of everything sent"
          picture="still-application-detail.webp"
          alt="An application after it was sent: every answer with where it came from, and the Sent check"
        >
          Each application with its answers and a picture of the form as it was sent.
        </Feature>
      </ul>
    </section>
  );
}

function Answer({ label, value, source, why }: { label: string; value: string; source: string; why?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-t border-line py-3 first:border-t-0">
      <span className="flex flex-col">
        <span className="type-meta text-muted-foreground">{label}</span>
        <span className="type-body font-medium">{value}</span>
      </span>
      <SourceBadge source={source} />
      {why ? <span className="col-span-2 type-meta text-muted-foreground">{why}</span> : null}
    </div>
  );
}

/** The ink band: what it will never do, beside one application's answers. */
export function InCharge() {
  const rules = [
    ["It applies only where you swiped right", "Never to a company you didn't pick."],
    ["Pay and notice period are only ever yours", "Never written by AI, never guessed."],
    ["Delete everything whenever you want", "Resume, answers and applications, from Account."],
  ];
  return (
    <section className="relative overflow-hidden bg-inverse text-inverse-foreground">
      <span aria-hidden="true" className="absolute -right-28 -bottom-52 hidden text-inverse-foreground/10 lg:block">
        <Wings size={620} />
      </span>
      <div className="relative mx-auto box-border grid w-full max-w-290 gap-8 px-5 py-16 lg:grid-cols-2 lg:items-center lg:gap-20 lg:py-26">
        <div>
          <h2 className="m-0 type-headline">You stay in charge</h2>
          <p className="m-0 mt-3 max-w-140 type-section font-normal text-inverse-foreground/65">You see every answer it gave.</p>
          <ul className="m-0 mt-8 list-none p-0">
            {rules.map(([title, sub]) => (
              <li key={title} className="flex gap-3.5 border-t border-inverse-foreground/15 py-3.5">
                <Icon name="check" size={18} className="mt-0.5 flex-none" />
                <span className="flex flex-col">
                  <span className="type-body font-medium">{title}</span>
                  <span className="type-meta text-inverse-foreground/65">{sub}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-card bg-background px-6 pt-2 pb-3 text-foreground shadow-lift">
          <div className="flex items-center gap-3 border-b border-line-strong py-3.5">
            <span className="flex flex-1 flex-col">
              <span className="type-body font-semibold">Security Analyst, SOC</span>
              <span className="type-meta text-muted-foreground">An example of what you see after it&apos;s sent</span>
            </span>
            <StatusMark kind="ok" size={22} />
          </div>
          <Answer label="Expected CTC" value="₹8L a year" source="user" />
          <Answer label="Are you willing to relocate to Pune?" value="Yes" source="guessed" why="You said you'd work anywhere in India." />
          <Answer label="Why do you want to work here?" value="Two years of SOC work in college labs is the closest thing…" source="ai_draft" />
        </div>
      </div>
    </section>
  );
}

export function Hiring({ employers, openJobs, companies }: { employers: EmployerRow[]; openJobs: number; companies: number }) {
  if (employers.length === 0) return null;
  return (
    <section className="py-16 lg:py-26">
      <div className="flex flex-col items-start gap-6 lg:flex-row lg:items-end lg:justify-between">
        <SectionHead title={`${count(openJobs)} open jobs in India`} sub="From each company's own job board, checked every few hours." />
        <Link href="/companies" className={cn(buttonVariants({ variant: "plain", size: "lg" }), "flex-none")}>
          All {count(companies)} companies
        </Link>
      </div>
      <ul className="m-0 mt-8 grid list-none gap-3 p-0 lg:mt-10 lg:grid-cols-4">
        {employers.slice(0, 8).map((row) => (
          <li key={row.slug}>
            <Link href={`/companies/${row.slug}`} className="flex items-center gap-3 rounded-card border border-line bg-surface p-3.5 active:bg-sunk">
              <CompanyMark name={row.name} logoUrl={row.logoUrl} size={40} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate type-body font-medium" title={row.name}>
                  {row.name}
                </span>
                <span className="type-meta text-muted-foreground">{count(row.openIndia)} open jobs</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const QUESTIONS: Array<[string, string]> = [
  ["Is it free?", "Yes, for now. If that changes, you'll be told before anything is charged."],
  ["Will it apply to anything without asking me?", "No. An application starts only when you swipe right on that job, or tap Apply on it."],
  ["What if it gives a wrong answer?", 'Anything it wasn\'t sure of is marked "Best guess" with its reason. Change it once and your answer is used from then on.'],
  ["Will recruiters know an agent filled it in?", "The application arrives through the company's own form, like any other. The facts in it are yours: your resume and what you told us. It never applies more than three times at one company in a week."],
  ["Do I have to give you my Naukri password?", "No. You connect Naukri with your mobile number and the code Naukri texts you. We never ask for a password."],
  ["Can I do all of it on WhatsApp?", "Nearly. Setting up, getting jobs, applying and answering a form's questions all work in the chat. Connecting Naukri and questions that need a file are done on the web, with the same number."],
];

export function Questions() {
  return (
    <section className="grid gap-8 pb-16 lg:grid-cols-[22.5rem_minmax(0,1fr)] lg:gap-20 lg:pb-26">
      <SectionHead title="Questions" />
      <div>
        {QUESTIONS.map(([question, answer], index) => (
          <details key={question} open={index === 0} className="group border-t border-line py-5 last:border-b">
            <summary className="flex cursor-pointer list-none items-start justify-between gap-4 type-section [&::-webkit-details-marker]:hidden">
              {question}
              <Icon name="chevronRight" size={18} className="mt-0.5 flex-none text-muted-foreground transition-transform duration-120 ease-calm group-open:rotate-90" />
            </summary>
            <p className="m-0 mt-2 max-w-150 type-body text-muted-foreground">{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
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

export function FromTheBlog({ posts }: { posts: Post[] }) {
  if (posts.length === 0) return null;
  return (
    <section className="pt-16 pb-10 lg:pt-26">
      <div className="flex flex-col items-start gap-6 lg:flex-row lg:items-end lg:justify-between">
        <SectionHead title="From the blog" />
        <Link href="/blog" className={cn(buttonVariants({ variant: "plain", size: "lg" }), "flex-none")}>
          All posts
        </Link>
      </div>
      <div className="mt-8 grid gap-4 lg:mt-10 lg:grid-cols-3 lg:gap-5">
        {posts.slice(0, 3).map((post, index) => (
          <PostCard key={post.slug} post={post} ink={index === 0} />
        ))}
      </div>
    </section>
  );
}
