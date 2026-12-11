import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Wings } from "@/components/brand/logo";
import { buttonVariants } from "@/components/ui/button";
import { Tag } from "@/components/ui/chip";
import { Icon } from "@/components/ui/icons";
import { CompanyMark, StatusMark } from "@/components/ui/marks";
import { SourceBadge } from "@/components/ui/source-badge";
import { Cover, ResumeStart, SectionHead, WhatsAppStart } from "@/components/site/chrome";
import { dateLabel, type Post } from "@/lib/content";
import type { EmployerRow } from "@/modules/jobs/employer-pages";

// The landing page's sections below the hero (design/landing.html, L1), in the order the page shows them. Cut back on
// 11 Dec (owner: "a lot of info at a few places"): each section says one thing, and the one action comes back once in
// the middle and once at the end. The person, the resume and the conversation drawn here are examples; the counts and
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

const BOARDS = ["Greenhouse", "Workday", "Naukri", "Ashby", "SmartRecruiters", "Keka", "Workable", "Zoho Recruit", "Hirist"];

/** The job sites it fills forms on, as one quiet line under the numbers. */
export function Boards() {
  return (
    <p className="m-0 flex flex-wrap items-baseline gap-x-5 gap-y-1.5 pt-6 type-body text-muted-foreground">
      <span>Fills in forms on</span>
      {BOARDS.map((board) => (
        <span key={board} className="font-medium text-foreground">
          {board}
        </span>
      ))}
    </p>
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

function Panel({ step, time, title, children, art }: { step: number; time: string; title: string; children: ReactNode; art: ReactNode }) {
  return (
    <li className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
      <div aria-hidden="true" className="flex h-56 items-center justify-center bg-sunk p-6">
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
  const trail = ["You picked this job", "Read the application form", "Wrote your answers", "Filled in the form", "Submitted"];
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
          art={
            <Mini className="max-w-60 rotate-3">
              <div className="flex items-center justify-between">
                <span className="type-body font-medium">Product Security Engineer</span>
                <span className="type-section text-brand-text">78</span>
              </div>
              <span className="text-muted-foreground">Noida, 1 to 3 years</span>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <span className="flex h-9 items-center justify-center rounded-control border border-line-strong font-semibold">Skip</span>
                <span className="flex h-9 items-center justify-center rounded-control bg-primary font-semibold text-primary-foreground">Apply</span>
              </div>
            </Mini>
          }
        >
          Each card says why the job fits you. Nothing goes to a company you didn&apos;t pick.
        </Panel>
        <Panel
          step={3}
          time={`About ${minutes} minutes, without you`}
          title="The form gets filled and sent"
          art={
            <Mini>
              {trail.map((line, index) => (
                <div key={line} className="flex items-center gap-2.5 py-1">
                  <Icon name="check" size={14} className="flex-none" />
                  <span className={index === trail.length - 1 ? "font-semibold" : undefined}>{line}</span>
                </div>
              ))}
            </Mini>
          }
        >
          On the company&apos;s own careers page. If it truly needs you, it asks.
        </Panel>
      </ol>
      <Again title="20 applications by hand is about 7 hours." sub="With Wingman it is 20 swipes. Free for now." />
    </section>
  );
}

function Bubble({ me = false, children, className }: { me?: boolean; children: ReactNode; className?: string }) {
  return <div className={cn("max-w-[86%] rounded-card px-3.5 py-3 type-body", me ? "self-end bg-inverse text-inverse-foreground" : "border border-line bg-surface", className)}>{children}</div>;
}

function Replies({ items, lead }: { items: string[]; lead?: string }) {
  return (
    <span className="mt-2.5 flex gap-2">
      {items.map((item) => (
        <span key={item} className={cn("flex h-9 flex-1 items-center justify-center rounded-control type-meta font-medium", item === lead ? "bg-primary text-primary-foreground" : "border border-line-strong")}>
          {item}
        </span>
      ))}
    </span>
  );
}

/** "Or do all of it on WhatsApp": the way in beside the conversation, which shows the steps itself. */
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
      <div className="flex w-full max-w-115 flex-col gap-2.5 rounded-card bg-sunk px-5 pb-6 lg:ml-auto">
        <div className="mb-1.5 flex items-center gap-3 border-b border-line-strong py-4">
          <span className="flex size-10 flex-none items-center justify-center rounded-control bg-inverse text-inverse-foreground">
            <Wings size={22} />
          </span>
          <span className="flex flex-col">
            <span className="type-body font-semibold">Wingman</span>
            <span className="type-meta text-muted-foreground">An example conversation</span>
          </span>
        </div>
        <Bubble me>Hi</Bubble>
        <Bubble me className="flex items-center gap-2.5">
          <Icon name="file" size={18} />
          <span className="flex flex-col">
            <span className="font-medium">Resume.pdf</span>
            <span className="type-meta opacity-70">212 KB</span>
          </span>
        </Bubble>
        <Bubble>
          <span className="font-medium">Security analyst, under a year of experience.</span>
          <span className="block type-meta text-muted-foreground">603 open jobs for these roles.</span>
          <Replies items={["Looks right", "Change something"]} />
        </Bubble>
        <Bubble className="min-w-70">
          <span className="font-medium">Security Analyst, SOC</span>
          <span className="block type-meta text-muted-foreground">Bengaluru, 0 to 2 years, 86 match</span>
          <Replies items={["Apply", "Skip"]} lead="Apply" />
        </Bubble>
        <Bubble>Sent. 24 questions answered.</Bubble>
      </div>
    </section>
  );
}

function Feature({ title, children, specimen }: { title: string; children: ReactNode; specimen: ReactNode }) {
  return (
    <li className="rounded-card border border-line bg-surface p-5 lg:p-6">
      <div aria-hidden="true" className="mb-5 flex min-h-24 flex-wrap content-center items-center gap-2 rounded-control bg-sunk p-4">
        {specimen}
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
          specimen={
            <>
              <span className="mr-2 type-score text-brand-text">86</span>
              <span className="min-w-0 flex-1 type-body">Your Burp Suite work is what this team asks for first.</span>
            </>
          }
        >
          A match number and one line on why. Roles that aren&apos;t yours are kept out.
        </Feature>
        <Feature
          title="Answer a question once"
          specimen={["resume", "user", "matched"].map((source) => (
            <SourceBadge key={source} source={source} />
          ))}
        >
          Reused when another form asks the same thing. Every answer shows where it came from.
        </Feature>
        <Feature
          title="One list of everything sent"
          specimen={
            <>
              <Tag className="gap-1.5 bg-surface">
                <Icon name="check" size={12} />
                Sent
              </Tag>
              <Tag className="bg-primary text-primary-foreground">Needs you</Tag>
            </>
          }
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
