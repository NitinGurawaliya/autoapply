"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Icon } from "@/components/ui/icons";
import { AccentPill, Chip, CountChip, RemovableChip, SkillTag, SoftChip, Tag } from "@/components/ui/chip";
import { FieldError, FieldLabel, InputBox, NativeSelect } from "@/components/ui/field";
import { CheckRow } from "@/components/ui/check-row";
import { OtpInput } from "@/components/ui/otp-input";
import { Surface } from "@/components/ui/surface";
import { CompanyMark, MatchBadge, StatusMark, StatusPill, stampClass } from "@/components/ui/marks";
import { SourceBadge } from "@/components/ui/source-badge";
import { JobFacts, MatchHero, ScoreBreakdown, SkillsPanel, WhyMatch } from "@/app/(app)/jobs/[id]/match-sections";
import type { FeedJob } from "@/modules/jobs";
import { ProgressBar, SegmentedProgress } from "@/components/ui/segmented-progress";
import { Eyebrow, Skeleton } from "@/components/ui/eyebrow";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ShellProvider } from "@/components/patterns/shell-context";
import { BackTopBar, FeedTopBar, TitleTopBar, UsagePill } from "@/components/patterns/top-bar";
import { AppNav } from "@/components/patterns/app-nav";
import { PageIntro, StepHeader, StickyFooter } from "@/components/patterns/layout";
import { ChipGroup } from "@/components/patterns/chip-group";
import { Callout, EmptyState, InfoNote, Row, SectionCard, TrustPanel } from "@/components/patterns/content";
import { DeckDoneArt, DeckEmptyArt, ResumeSketch, SignInArt } from "@/components/patterns/drawings";
import { JobCard } from "@/components/patterns/job-card";
import { StackCount, SwipeStage } from "@/components/patterns/swipe-stage";
import { reactionFace, reactionLine } from "@/components/patterns/agent-toast";
import { ProfileMenu } from "@/components/patterns/profile-menu";
import { say, type Say } from "@/components/wingman-says";
import { AgentStatus } from "@/components/patterns/agent-status";
import { SignInStreamDemo } from "./sign-in-stream-demo";
import { FaceLogo, WingmanFace, type Expression } from "@/components/brand/face";

const EXPRESSIONS: [Expression, string][] = [
  ["idle", "Waiting"],
  ["read", "Reading"],
  ["wow", "Great match"],
  ["wink", "Good pick"],
  ["happy", "Sent"],
  ["side", "Long form"],
  ["think", "Needs you"],
  ["sad", "Didn't go through"],
  ["sleepy", "Done for today"],
];
import { EmployerAccounts } from "@/app/(app)/account/employer-accounts";
import { AnimatePresence } from "framer-motion";
import { SentToast } from "@/components/sent-celebration";
import type { SentNews } from "@/components/applications-summary";

/** The "Sent!" moment on demand: one application (a first, a tenth) or several sent while away. */
function SentDemo() {
  const [shown, setShown] = useState<SentNews | null>(null);
  const one = (total: number): SentNews => ({ sent: [{ id: "demo", company: "Stripe", logoUrl: null, title: "Software Engineer, Payments", submittedAt: 1 }], sentTotal: total, sentThisWeek: 4 });
  const several: SentNews = {
    sent: [
      { id: "a", company: "Stripe", logoUrl: null, title: "Software Engineer", submittedAt: 1 },
      { id: "b", company: "Razorpay", logoUrl: null, title: "Frontend Engineer", submittedAt: 2 },
      { id: "c", company: "Jupiter", logoUrl: null, title: "Backend Engineer", submittedAt: 3 },
    ],
    sentTotal: 7,
    sentThisWeek: 3,
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="line" size="row" onClick={() => setShown(one(1))}>First one</Button>
      <Button variant="line" size="row" onClick={() => setShown(one(10))}>Tenth</Button>
      <Button variant="line" size="row" onClick={() => setShown(one(3))}>This week</Button>
      <Button variant="line" size="row" onClick={() => setShown(several)}>While away</Button>
      <div className="pointer-events-none fixed inset-x-0 top-16 z-50 mx-auto box-border w-full max-w-120 px-4">
        <AnimatePresence>{shown ? <SentToast key={JSON.stringify(shown)} news={shown} onDone={() => setShown(null)} onOpen={() => setShown(null)} /> : null}</AnimatePresence>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <Eyebrow as="h2">{title}</Eyebrow>
      {children}
    </section>
  );
}

function Primitives() {
  const [notice, setNotice] = useState("30 days");
  const [code, setCode] = useState("48");
  const [remember, setRemember] = useState(true);
  return (
    <div className="flex flex-col gap-8">
      <Section title="Wingman's face">
        <FaceLogo />
        <div className="grid grid-cols-3 gap-4">
          {EXPRESSIONS.map(([x, name]) => (
            <div key={x} className="flex flex-col items-center gap-2">
              <WingmanFace expression={x} size={64} />
              <span className="type-meta text-muted-foreground">{name}</span>
            </div>
          ))}
        </div>
        <div className="flex items-end gap-4">
          {[28, 32, 56, 64, 76].map((z) => (
            <WingmanFace key={z} size={z} />
          ))}
        </div>
      </Section>

      <Section title="Type">
        <p className="m-0 type-score">Swipe right.</p>
        <p className="m-0 type-heading">Backend Engineer, Payments</p>
        <p className="m-0 type-heading">Applications</p>
        <p className="m-0 type-heading">You&apos;re all caught up</p>
        <p className="m-0 type-heading">Filters</p>
        <p className="m-0 type-heading">Can you work from our Pune office 3 days a week?</p>
        <p className="m-0 type-section">Your Go, Postgres and Kafka work lines up.</p>
        <p className="m-0 type-body">Backend Engineer, Payments</p>
        <p className="m-0 type-meta text-muted-foreground">Lumen Pay · paused 4m ago</p>
      </Section>

      <Section title="Buttons">
        <Button variant="primary" size="xl">Show 48 jobs</Button>
        <Button variant="primary" size="xl" disabled>Read my resume</Button>
        <Button variant="line" size="lg">Widen my filters</Button>
        <div className="grid grid-cols-2 gap-2.5">
          <Button variant="strong" size="lg">Paste code</Button>
          <Button variant="plain" size="lg">Open email</Button>
        </div>
        <Button variant="primary" size="md">Retry</Button>
        <Button variant="plain" size="md">Leave it</Button>
        <div className="flex gap-4">
          <Button variant="underline" size="text">Reset</Button>
          <Button variant="quiet" size="text">Later</Button>
        </div>
      </Section>

      {/* Every state of the two buttons a screen uses (Phase O3): rest, pressed, focus, disabled, loading. */}
      <Section title="Button states">
        {(["primary", "line"] as const).map((variant) => (
          <div key={variant} className="grid grid-cols-5 gap-1.5">
            <Button variant={variant} size="md" className="px-0">{variant === "primary" ? "Apply" : "Skip"}</Button>
            <Button variant={variant} size="md" className={variant === "primary" ? "scale-98 bg-brand-press px-0" : "scale-98 bg-sunk px-0"}>{variant === "primary" ? "Apply" : "Skip"}</Button>
            <Button variant={variant} size="md" className="px-0 ring-2 ring-ring ring-offset-2 ring-offset-background">{variant === "primary" ? "Apply" : "Skip"}</Button>
            <Button variant={variant} size="md" className="px-0" disabled>{variant === "primary" ? "Apply" : "Skip"}</Button>
            <Button variant={variant} size="md" className="px-0" aria-busy="true" aria-label={variant === "primary" ? "Sending" : "Skipping"}>
              <span aria-hidden="true" className="size-4 animate-spin rounded-full border border-current border-r-transparent" />
            </Button>
          </div>
        ))}
        <div className="grid grid-cols-5 gap-1.5 text-center type-meta text-muted-foreground">
          <span>Rest</span><span>Pressed</span><span>Focus</span><span>Disabled</span><span>Loading</span>
        </div>
      </Section>

      <Section title="Icon buttons">
        <div className="flex items-center gap-3">
          <IconButton variant="subtle" aria-label="Your profile and sign out">AK</IconButton>
          <IconButton variant="line" aria-label="Filters"><Icon name="filters" size={20} /></IconButton>
          <IconButton variant="ghost" aria-label="Back"><Icon name="back" size={22} /></IconButton>
          <IconButton variant="skip" size="skip" aria-label="Skip"><Icon name="close" size={26} /></IconButton>
          <IconButton variant="apply" size="apply" aria-label="Apply"><Icon name="check" size={30} /></IconButton>
        </div>
      </Section>

      <Section title="Chips">
        <div className="flex flex-wrap gap-2">
          {["Immediate", "15 days", "30 days", "60 days"].map((label) => (
            <Chip key={label} selected={notice === label} onClick={() => setNotice(label)}>{label}</Chip>
          ))}
        </div>
        <div className="flex gap-2 overflow-x-auto">
          <Chip shape="tab" selected count={26}>All</Chip>
          <Chip shape="tab" count={2}>Needs you</Chip>
          <Chip shape="tab" count={3}>In progress</Chip>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Chip shape="block" selected>Yes</Chip>
          <Chip shape="block">No</Chip>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <Chip shape="answer" selected>Yes</Chip>
          <Chip shape="answer">No</Chip>
        </div>
        <div className="flex flex-wrap gap-2">
          <RemovableChip aria-label="Remove filter US">US</RemovableChip>
          <Tag>Bengaluru · Hybrid</Tag>
          <Tag>Asks 2–4 yrs</Tag>
          <SoftChip>19 sent today</SoftChip>
          <SkillTag>Postgres</SkillTag>
          <AccentPill>Needs you · 1 of 2</AccentPill>
          <CountChip label="Resume" count={5} />
          <CountChip label="AI draft" count={1} dashed />
        </div>
      </Section>

      <Section title="Fields">
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor="g-ctc">Current CTC</FieldLabel>
          <InputBox id="g-ctc" inputMode="decimal" defaultValue="12.5" prefix="₹" suffix="lakh a year" />
        </div>
        <div className="flex flex-col gap-2">
          <FieldLabel tone="small" htmlFor="g-ph">Phone</FieldLabel>
          <InputBox id="g-ph" tone="soft" inputMode="numeric" placeholder="10-digit mobile" prefix="+91" />
        </div>
        <div className="flex flex-col gap-2">
          <FieldLabel tone="muted" htmlFor="g-visa">Current visa status</FieldLabel>
          <NativeSelect id="g-visa"><option>No work visa yet</option><option>H-1B</option></NativeSelect>
        </div>
        <FieldError>Their form rejected this one</FieldError>
        <CheckRow title="Remember for similar questions" hint="So you're never asked this twice." checked={remember} onChange={() => setRemember(!remember)} />
      </Section>

      <Section title="Code input">
        <OtpInput id="g-code" label="8-character code" length={8} value={code} onChange={setCode} />
      </Section>

      <Section title="Surfaces">
        <Surface variant="raised" className="p-4">Raised · ink edge and hard shadow</Surface>
        <Surface variant="quiet" radius="row" className="p-4">Quiet · hairline</Surface>
        <Surface variant="dashed" radius="row" className="p-4">Dashed · didn&apos;t go through</Surface>
        <Surface variant="outline" className="p-4">Dashed ink · missing field</Surface>
        <Surface variant="subtle" className="p-4">Subtle · trust panel</Surface>
      </Section>

      <Section title="Marks">
        <div className="flex items-center gap-3">
          <CompanyMark name="Lumen Pay" size={56} />
          <CompanyMark name="Lumen Pay" size={48} />
          <CompanyMark name="Kestrel Labs" size={44} />
          <CompanyMark name="Tidewave" size={40} tone="subtle" />
          <CompanyMark name="Arcwise" size={40} tone="outline" />
          <CompanyMark name="Lumen Pay" size={36} tone="accent" />
        </div>
        <div className="flex items-center gap-4">
          <MatchBadge score={86} />
          <MatchBadge score={86} size="md" />
          <StatusMark kind="ok" />
          <StatusMark kind="stop" />
          <StatusMark kind="wait" />
        </div>
        <div className="relative h-36 overflow-hidden rounded-panel border border-line bg-surface">
          <span className={stampClass("apply")}>Apply</span>
          <span className={stampClass("skip")}>Skip</span>
        </div>
        <StatusPill kind="ok">Sent today, 10:42</StatusPill>
        <StatusPill kind="stop">Didn&apos;t go through</StatusPill>
      </Section>

      <Section title="Source badges">
        <div className="flex flex-wrap gap-2">
          {["resume", "user", "matched", "derived", "default", "ai_draft", "guessed"].map((source) => (
            <SourceBadge key={source} source={source} />
          ))}
        </div>
      </Section>

      <Section title="Progress">
        <SegmentedProgress count={3} done={1} thickness={6} />
        <SegmentedProgress count={4} done={2} />
        <div className="rounded-card bg-inverse p-3.5">
          <SegmentedProgress count={4} done={2} tone="toast" thickness={4} />
        </div>
        <ProgressBar value={60} />
        <Skeleton className="h-20" />
      </Section>

      <Section title="Sheet">
        <Sheet>
          <SheetTrigger render={<Button variant="line" size="lg" />}>Open a sheet</SheetTrigger>
          <SheetContent aria-label="Example sheet">
            <SheetTitle className="mt-2.5 type-heading">Filters</SheetTitle>
            <p className="type-body text-muted-foreground">Tap outside or press Escape to close.</p>
          </SheetContent>
        </Sheet>
      </Section>
    </div>
  );
}

const JOB = {
  company: "Lumen Pay",
  role: "Backend Engineer, Payments",
  posted: "Posted 3h ago",
  why: "Your Go, Postgres and Kafka work lines up, and your 3 years fits their 2–4.",
  where: "Bengaluru · Hybrid",
  experience: { label: "2+ yrs", over: false },
  salary: "₹18L – ₹28L",
  stage: "Startup",
  skills: { have: ["Go", "PostgreSQL", "Kafka"], missing: ["Kubernetes"], split: true, total: 6, mentioned: ["Terraform", "Docker"] },
  score: 86,
  parts: [
    { label: "The work", points: 40, max: 50 },
    { label: "Skills", points: 36, max: 40 },
    { label: "Experience", points: 10, max: 10 },
  ],
  board: "Greenhouse",
};

// The job page's sections on a sample match (Phase O4), so they can be checked without a signed-in feed.
const MATCH = {
  score: 86,
  reason: "React and TypeScript, the stack on your resume",
  breakdown: {
    parts: [
      { key: "work", label: "The work", points: 40, max: 50, note: "Rated a strong fit (35 of 35); reads close to your resume (5 of 15)" },
      { key: "skills", label: "Skills", points: 36, max: 40, note: "You have 5 of its 6 required skills and 2 of 4 nice to have" },
      { key: "experience", label: "Experience", points: 10, max: 10, note: "Asks 0+ years; you have 1 year" },
    ],
    adjustments: [],
  },
  skills: { have: ["React", "TypeScript", "Next.js", "CSS", "Git"], missing: ["Jest"], split: true, total: 9, mentioned: ["Storybook", "GraphQL", "Cypress"] },
} as unknown as FeedJob;

const DECK = [
  { ...JOB, board: "Greenhouse" },
  { ...JOB, company: "Northwind Logistics", role: "Platform Engineer", board: "Lever", score: 78 },
  { ...JOB, company: "Acme Health", role: "Senior Data Engineer, Clinical Analytics and Reporting", board: "Ashby", score: 71 },
  { ...JOB, company: "Lumen Pay", role: "Site Reliability Engineer", board: "Greenhouse", score: 69 },
].map((card, index) => ({ id: `demo-${index}`, card: { ...card, detailHref: "#" } }));

// Each of Wingman's lines after a swipe, said by the nav's icon (the bars above): press one to hear it.
const SAYS: Say[] = [
  { key: 1, expression: reactionFace({ kind: "apply", score: 88 }), text: reactionLine({ kind: "apply", score: 88 }, "Lumen Pay"), detail: "Getting ready to apply" },
  { key: 2, expression: reactionFace({ kind: "apply", score: 82 }), text: reactionLine({ kind: "apply", score: 82 }, "Kite Analytics"), detail: "Getting ready to apply" },
  { key: 3, expression: reactionFace({ kind: "apply", score: 72 }), text: reactionLine({ kind: "apply", score: 72 }, "Tessera"), detail: "Getting ready to apply" },
  { key: 4, expression: reactionFace({ kind: "skip" }), text: reactionLine({ kind: "skip" }, "") },
  { key: 5, expression: "read", text: "On it. Filling Barclays' form.", detail: "Reading the application form", href: "#", action: "View" },
  { key: 6, expression: "happy", text: "Sent to Lumen Pay.", detail: "Your agent submitted it", href: "#", action: "View" },
  { key: 7, expression: "think", tone: "needs", text: "Lumen Pay", detail: "One question only you can answer", href: "#", action: "Answer" },
  { key: 8, expression: "sad", tone: "failed", text: "Didn't go through.", detail: "Below your match threshold · Lumen Pay", href: "#", action: "View" },
  { key: 9, expression: "sleepy", text: "That's today's free applications.", detail: "This job is kept for you." },
  { key: 10, expression: "sad", text: "I'm busy right now.", detail: "Several applications are on the way. Swipe again in a minute." },
];

function SaysDemo() {
  return (
    <div className="flex flex-wrap gap-2">
      {SAYS.map((line) => (
        <Button key={line.key} variant="line" size="md" onClick={() => say({ ...line, key: Date.now() })}>
          {line.expression}
        </Button>
      ))}
      <Button variant="plain" size="md" onClick={() => say(null)}>
        Quiet
      </Button>
    </div>
  );
}

function DeckDemo() {
  const [cards, setCards] = useState(DECK);
  const [opened, setOpened] = useState<string | null>(null);
  if (cards.length === 0) return <Button variant="line" size="row" onClick={() => setCards(DECK)}>Deal again</Button>;
  return (
    <div className="flex flex-col">
      <StackCount total={cards.length} />
      <SwipeStage top={cards[0]} next={cards[1]} after={cards[2]} onCommit={() => setCards((current) => current.slice(1))} onOpen={() => setOpened(cards[0].card.company)} />
      {opened ? <p className="m-0 mt-3 text-center text-sm text-muted-foreground">Opened {opened}</p> : null}
    </div>
  );
}

function Patterns() {
  const [places, setPlaces] = useState(["India", "Remote"]);
  return (
    <ShellProvider value={{ name: "Aarav Kumar", email: "aarav.kumar@email.com", signOut: <Button variant="plain" size="row" className="w-full">Sign out</Button> }}>
      <div className="flex flex-col gap-8">
        <Section title="Streamed sign-in (K8)">
          <SignInStreamDemo />
        </Section>
        <Section title="Top bars">
          <div className="-mx-5 flex flex-col gap-5">
            <FeedTopBar
              usage={<UsagePill sent={18} used={18} cap={100} />}
              filters={<IconButton variant="line" aria-label="Filters"><Icon name="filters" size={20} /></IconButton>}
            />
            <TitleTopBar title="Applications" sub="19 sent today · 3 in progress" />
            <BackTopBar href="#" label="Application" backLabel="Back to applications" />
            <StepHeader step={2} onBack={() => undefined} />
          </div>
        </Section>
        <Section title="Tab bar">
          <div className="-mx-5"><AppNav size="sm" placement="static" current="/feed" /></div>
        </Section>
        <Section title="Pro (design/journey.html .pro)">
          <ShellProvider value={{ name: "Aarav Kumar", email: "aarav.kumar@email.com", signOut: <Button variant="plain" size="row" className="w-full">Sign out</Button>, pro: true }}>
            <div className="-mx-5"><AppNav size="sm" placement="static" current="/feed" /></div>
            <div className="flex"><UsagePill sent={18} used={18} cap={100} pro /></div>
            <div className="flex justify-end"><ProfileMenu align="right" /></div>
          </ShellProvider>
        </Section>
        <Section title="Sent moment">
          <SentDemo />
        </Section>
        <Section title="Job page">
          <MatchHero score={86} tier="strong" reason={MATCH.reason} />
          <JobFacts
            items={[
              { label: "Location", value: "Bengaluru, on-site" },
              { label: "Experience", value: "2+ yrs · you have 1", gap: true },
              { label: "Pay", value: "Not published", quiet: true },
              { label: "Company", value: "Startup" },
            ]}
          />
          <div className="mt-8 flex flex-col gap-8">
            <WhyMatch job={MATCH} />
            <SkillsPanel skills={MATCH.skills} />
            <ScoreBreakdown score={86} breakdown={MATCH.breakdown} />
          </div>
        </Section>

        <Section title="Job card">
          <div className="relative mt-4.5 grid grid-cols-[minmax(0,1fr)]">
            <article className="relative h-115">
              <JobCard job={{ ...JOB, formFields: 23 }} />
            </article>
          </div>
          <div className="relative mt-4.5 grid grid-cols-[minmax(0,1fr)]">
            <article className="relative h-115">
              <JobCard
                job={{
                  ...JOB,
                  company: "International Business Machines Corporation India Private Limited",
                  role: "Senior Staff Software Engineer, Distributed Systems Infrastructure and Developer Productivity Platform",
                  why: "Your Go, Postgres and Kafka work lines up with their platform team, your 3 years of backend work fits the 2 to 4 they ask for, and your open-source work on queues is close to what they run in production every day.",
                  where: "Bengaluru, Karnataka, India · Hyderabad, Telangana, India · Hybrid",
                  isNew: true,
                  board: "Lever",
                  detailHref: "#",
                  formFields: 34,
                }}
              />
            </article>
          </div>
          <div className="relative mt-4.5 grid grid-cols-[minmax(0,1fr)]">
            <article className="relative h-115">
              <JobCard job={{ ...JOB, company: "Anthropic", logoUrl: "https://s8-recruiting.cdn.greenhouse.io/external_greenhouse_job_boards/logos/400/040/300/original/2025-04-07-greenhouse.png?1744056137", score: 64, board: "Ashby", skills: { have: ["SQL", "REST", "Python"], missing: [], split: true, total: 12, mentioned: ["Wireshark", "Datadog", "Grafana", "Prometheus", "Jira", "AWS", "GCP", "Azure", "Bash"] } }} />
            </article>
          </div>
        </Section>
        <Section title="Swipe deck">
          <DeckDemo />
        </Section>
        <Section title="Wingman says (the nav's icon, no toast)">
          <SaysDemo />
        </Section>
        <Section title="Agent at work">
          <AgentStatus text="Getting ready to apply" />
          <AgentStatus text="Reading the application form" detail="Your agent is applying to Lumen Pay" />
          <AgentStatus text="Writing your answers" size={28} />
          <AgentStatus text="Sent" active={false} />
        </Section>
        <Section title="Page intro and notes">
          <PageIntro title="Start with your resume" sub="We read it once, so you never retype your details again." />
          <PageIntro eyebrow="Questions 1 of 2" title="A few answers every form asks" />
          <InfoNote>Private to you. Used only for jobs you swipe right on.</InfoNote>
          <InfoNote size="sm">The agent never answers questions like this without you.</InfoNote>
          <Callout>We never guess these. They only go to jobs you swipe right on, and if a form asks something new, we&apos;ll pause and ask you.</Callout>
          <ChipGroup
            legend="Where · pick any"
            options={["India", "Remote", "Abroad"].map((label) => ({ label, selected: places.includes(label), onSelect: () => setPlaces(places.includes(label) ? places.filter((x) => x !== label) : [...places, label]) }))}
          />
        </Section>
        <Section title="Section card">
          <SectionCard title="Basics" action={<span className="text-xs text-muted-foreground">From your resume</span>}>
            <Row label="Full name" value="Aarav Kumar" action={<IconButton aria-label="Edit full name" className="text-muted-foreground"><Icon name="edit" size={18} /></IconButton>} />
            <Row label="Jun 2022 to now · Bengaluru" value="Backend Engineer · Finch Labs" order="value-first" />
          </SectionCard>
          <TrustPanel text="Every answer came from your resume, from you, or a standard default." counts={[{ source: "resume", count: 5 }, { source: "user", count: 5 }, { source: "ai_draft", count: 1 }]} />
        </Section>
        <Section title="Empty states">
          <EmptyState art={<DeckDoneArt />} title="You're all caught up" text="You've seen every match for now." actions={<Button variant="primary" size="xl">See my applications</Button>} />
          <EmptyState art={<DeckEmptyArt />} title="No jobs match these filters" text="Try removing one." headingLevel="h2" />
        </Section>
        <Section title="Drawings">
          <SignInArt />
          <ResumeSketch band={2} />
        </Section>
        <Section title="Employer accounts">
          <EmployerAccounts passwordSet={false} allowed={null} accounts={[]} />
          <EmployerAccounts
            passwordSet
            allowed
            accounts={[
              { id: "a", system: "workday", employer: "cotality", state: "active", createdDays: 0 },
              { id: "b", system: "workday", employer: "bristolmyerssquibb", state: "needs_verification", createdDays: 1 },
              { id: "c", system: "workday", employer: "otis", state: "exists_elsewhere", createdDays: 4 },
            ]}
          />
        </Section>
        <Section title="Sticky footer">
          <div className="-mx-6"><StickyFooter><Button variant="primary" size="xl" className="w-full">Looks right</Button></StickyFooter></div>
        </Section>
      </div>
    </ShellProvider>
  );
}

export function Gallery() {
  return (
    <div className="flex flex-wrap items-start">
      <div data-gallery="light" className="box-border w-97.5 bg-background px-5 py-10 text-foreground">
        <Primitives />
        <div className="mt-12"><Patterns /></div>
      </div>
      <div data-gallery="dark" className="dark box-border w-97.5 bg-background px-5 py-10 text-foreground">
        <Primitives />
        <div className="mt-12"><Patterns /></div>
      </div>
    </div>
  );
}
