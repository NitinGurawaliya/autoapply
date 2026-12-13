"use client";

import { forgetVisitedPages } from "@/lib/forget-pages";
import { duration, ease } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { WingmanFace } from "@/components/brand/face";
import { ScreenBody } from "@/components/patterns/layout";
import { JourneyProgress, Tick, WingmanLine } from "../journey";

/** What the upload's refusal (api/profile/resume, modules/profile/parseResume.ts) means to the user. */
const UPLOAD_ERRORS: Record<string, string> = {
  no_text: "This PDF has no text I can read (it may be a scan). Export your resume as a text PDF and try again.",
  nothing_found: "I couldn't find your work, skills or education in this PDF. Check it's your resume and try again.",
  no_name: "I couldn't find your name on this resume. Add it to the PDF and try again.",
  parse_failed: "I couldn't read your resume just now. Try again in a minute.",
  read_failed: "I couldn't read your resume just now. Try again in a minute.",
  rate_limited: "Too many uploads in the last hour. Try again later.",
  pdf_required: "Choose a PDF resume, up to 5 MB.",
};

/** "a minute", "40 minutes", "3 hours": how long a limit lasts, in words. */
function waitWords(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes >= 60) {
    const hours = Math.round(minutes / 60);
    return hours === 1 ? "an hour" : `${hours} hours`;
  }
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

/**
 * A signed-out upload refused by its limits (docs/journey/TDD.md 4.8, 4.10): 5 an hour and 15 a day from one address,
 * 3 per guest (rate_limited), or every guest of the day taken (guests_full). The way that still works is WhatsApp.
 */
function limitWords(code: string, retryAfterSeconds: number | undefined) {
  if (code === "guests_full") return "I've read all the resumes I can for today. Try again tomorrow.";
  return `That's a lot of uploads from here. Try again in ${waitWords(retryAfterSeconds ?? 3600)}.`;
}

/** How long a read usually takes (18 s measured on 21 Nov): past it (and a little more), the screen says so. */
const TYPICAL_MS = 20_000;
/** A found fact lands every this many ms once the read is back (journey: 0.6 s apart). */
const LAND_MS = 600;

type Stage = "hello" | "pick" | "reading";
/** The four facts the reading screen ticks, in the journey's order; null until the read is back. */
type Found = { label: string; fact: React.ReactNode | null };

const WAITING: Found[] = [
  { label: "What you do", fact: null },
  { label: "Your experience", fact: null },
  { label: "Your skills", fact: null },
  { label: "Where you live", fact: null },
];

type ProfileFacts = { currentTitle?: string | null; currentCompany?: string | null; yearsExperience?: number | null; skills?: string[]; city?: string | null };

/** The facts as the journey reads them back: "Frontend engineer", "2 years at Kestrel Labs", "React, TypeScript and 6 more". */
function factsOf(profile: ProfileFacts | null): Found[] {
  const years = profile?.yearsExperience;
  const skills = profile?.skills ?? [];
  const experience =
    years != null && years >= 1 ? (
      <>
        <b className="font-semibold">
          {years} {years === 1 ? "year" : "years"}
        </b>
        {profile?.currentCompany ? ` at ${profile.currentCompany}` : null}
      </>
    ) : (
      <>
        <b className="font-semibold">Fresher</b>
        {profile?.currentCompany ? `, ${profile.currentCompany}` : null}
      </>
    );
  return [
    { label: "What you do", fact: profile?.currentTitle ? <b className="font-semibold">{profile.currentTitle}</b> : "Your work, read" },
    { label: "Your experience", fact: experience },
    {
      label: "Your skills",
      fact: skills.length ? (
        <>
          <b className="font-semibold">{skills.slice(0, 2).join(", ")}</b>
          {skills.length > 2 ? ` and ${skills.length - 2} more` : null}
        </>
      ) : (
        "Skills, none listed"
      ),
    },
    {
      label: "Where you live",
      fact: profile?.city ? (
        <>
          Lives in <b className="font-semibold">{profile.city}</b>
        </>
      ) : (
        "Where you live, not listed"
      ),
    },
  ];
}

/**
 * Onboarding's first screens as `design/journey.html` draws them (Phase D, D4): Wingman says hello (only to someone with
 * no resume yet), the upload with its two promises, then Wingman reading it, each fact ticking as it lands, and on to
 * "This is you?". The upload is POST /api/profile/resume; the facts come from GET /api/profile once it is read.
 */
export function ResumeUploadForm({
  signOut,
  hello = false,
  forJob = false,
  whatsappUrl = null,
  guest = null,
}: {
  signOut: React.ReactNode;
  hello?: boolean;
  forJob?: boolean;
  whatsappUrl?: string | null;
  /** D5 (docs/journey/TDD.md 4.5): signed out, the upload makes a guest; `expired`: a guest deleted after its day. */
  guest?: { expired: boolean } | null;
}) {
  const router = useRouter();
  const reduced = useReducedMotion();
  // A guest's upload goes through Vercel's 4.5 MB request cap (api/guest/resume takes 4 MB); signed in, today's 5 MB.
  const maxMb = guest ? 4 : 5;
  const input = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<Stage>(hello ? "hello" : "pick");
  const [file, setFile] = useState<File | null>(null);
  const [found, setFound] = useState<Found[]>(WAITING);
  const [landed, setLanded] = useState(0);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  // The upload limits (signed out): what to say, and the WhatsApp offer in place of "Read it".
  const [limited, setLimited] = useState("");

  // Past the usual time, one honest line about it; never a fake finish.
  useEffect(() => {
    if (stage !== "reading") return;
    const timer = window.setTimeout(() => setSlow(true), TYPICAL_MS + 5000);
    return () => window.clearTimeout(timer);
  }, [stage]);

  function choose(picked: File | undefined) {
    if (!picked) return;
    // A refused file never leaves the last one picked: "Read it" would send that one instead.
    const refuse = (message: string) => {
      setError(message);
      setFile(null);
      if (input.current) input.current.value = "";
    };
    if (!/\.pdf$/i.test(picked.name) && picked.type !== "application/pdf") {
      refuse("Choose a PDF resume.");
      return;
    }
    if (picked.size > maxMb * 1_000_000) {
      refuse(`That PDF is over ${maxMb} MB. Choose a smaller one.`);
      return;
    }
    setError("");
    setFile(picked);
  }

  async function read() {
    if (!file) return;
    setError("");
    setSlow(false);
    setFound(WAITING);
    setLanded(0);
    setStage("reading");
    const body = new FormData();
    body.set("resume", file);
    const response = await fetch(guest ? "/api/guest/resume" : "/api/profile/resume", { method: "POST", body }).catch(() => null);
    if (!response?.ok) {
      const refusal = response ? ((await response.json().catch(() => null)) as { error?: string; retryAfterSeconds?: number } | null) : null;
      const code = refusal?.error;
      // Signed in in another tab meanwhile: the signed-in upload is the one to use.
      if (code === "signed_in") {
        window.location.reload();
        return;
      }
      if (guest && (code === "rate_limited" || code === "guests_full")) {
        setLimited(limitWords(code, refusal?.retryAfterSeconds));
        setStage("pick");
        return;
      }
      // Offline, or our side broke: the PDF isn't to blame, so the file stays picked for another try.
      if (!response || response.status >= 500) {
        setError((code && UPLOAD_ERRORS[code]) || "That didn't go through. Check your connection and try again.");
        setStage("pick");
        return;
      }
      setError(code === "pdf_required" ? `Choose a PDF resume, up to ${maxMb} MB.` : (code && UPLOAD_ERRORS[code]) || "I couldn't read that PDF. Try another file.");
      setFile(null);
      if (input.current) input.current.value = "";
      setStage("pick");
      return;
    }
    // A replaced resume's changes, for the profile screen (sessionStorage: it may be unavailable, then nothing shows).
    const result = (await response.json().catch(() => null)) as { next?: string; changes?: { replaced?: boolean } } | null;
    const next = result?.next ?? "/onboarding/confirm";
    try {
      if (result?.changes?.replaced) sessionStorage.setItem("resume-changes", JSON.stringify(result.changes));
      else sessionStorage.removeItem("resume-changes");
    } catch {
      /* private mode: the profile screen shows the profile without the summary */
    }
    void forgetVisitedPages(); // a new resume changes the feed
    // What was read, ticked one by one; without it, straight on (the next screen shows it all anyway).
    const profile = (await fetch(guest ? "/api/guest/profile" : "/api/profile")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as ProfileFacts | null;
    router.prefetch(next);
    if (!profile || reduced) {
      if (profile) {
        setFound(factsOf(profile));
        setLanded(WAITING.length);
      }
      router.push(next);
      return;
    }
    setFound(factsOf(profile));
    for (let i = 1; i <= WAITING.length; i += 1) window.setTimeout(() => setLanded(i), i * LAND_MS - LAND_MS / 2);
    window.setTimeout(() => router.push(next), WAITING.length * LAND_MS + 700);
  }

  const slide = reduced
    ? {}
    : { initial: { opacity: 0, x: 24 }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: -24 }, transition: { duration: duration.word, ease: ease.calm } };

  return (
    <>
      <JourneyProgress step={stage === "hello" ? "hello" : stage === "pick" ? "resume" : "reading"} />
      <AnimatePresence mode="wait" initial={false}>
        {stage === "hello" ? (
          <motion.div key="hello" className="flex min-h-0 flex-1 flex-col" {...slide}>
            <ScreenBody>
              <div className="flex flex-1 flex-col items-center justify-center text-center">
                <motion.span
                  className="mb-6.5 rounded-card shadow-lift"
                  initial={reduced ? false : { opacity: 0, scale: 0.7, rotate: -8 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  transition={{ duration: 0.8, ease: ease.calm }}
                >
                  <WingmanFace expression="idle" size={92} label="Wingman" />
                </motion.span>
                <h1 className="m-0 mb-2 type-heading">Hi, I&apos;m Wingman.</h1>
                <p className="m-0 type-body text-muted-foreground">
                  I find jobs that fit you and do their forms.
                  <br />
                  You&apos;ve typed enough.
                </p>
              </div>
              <div className="flex flex-col gap-2 pt-6">
                <Button variant="primary" size="xl" className="w-full" onClick={() => setStage("pick")}>
                  Let&apos;s go
                </Button>
                <p className="m-0 text-center type-meta text-faint">About 2 minutes, once.</p>
              </div>
            </ScreenBody>
          </motion.div>
        ) : stage === "pick" ? (
          <motion.div key="pick" className="flex min-h-0 flex-1 flex-col" {...slide}>
            <ScreenBody>
              <WingmanLine expression={guest?.expired ? "sleepy" : "idle"}>{guest?.expired ? "A day went by, so I deleted your resume." : "First, your resume."}</WingmanLine>
              <h1 className="m-0 mb-2 type-heading">What&apos;s on your resume?</h1>
              <p className="m-0 type-body text-muted-foreground">
                {forJob ? "I'll read it and use it for this job and every one after it." : "I'll read it and show you the jobs that fit. Nothing goes to a company yet."}
              </p>
              <input
                ref={input}
                id="resume"
                name="resume"
                type="file"
                accept="application/pdf,.pdf"
                className="sr-only"
                aria-label="Resume PDF"
                onChange={(event) => choose(event.target.files?.[0])}
              />
              {file ? (
                <button
                  type="button"
                  onClick={() => input.current?.click()}
                  aria-label={`${file.name} chosen. Choose another`}
                  className="mt-5.5 box-border flex w-full cursor-pointer items-center gap-3.5 rounded-card border-0 bg-surface p-4 text-left text-foreground shadow-lift"
                >
                  <span className="grid h-12.5 w-10 flex-none place-items-center rounded-tile bg-inverse text-xs font-bold text-inverse-foreground">PDF</span>
                  <span className="min-w-0 flex-1">
                    <b className="block truncate font-semibold">{file.name}</b>
                    <span className="type-meta text-muted-foreground">{Math.max(1, Math.round(file.size / 1024))} kB</span>
                  </span>
                  <Tick className="ml-auto" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => input.current?.click()}
                  className="mt-5.5 box-border w-full cursor-pointer rounded-card border border-dashed border-line-strong bg-surface px-5 py-8 text-center text-foreground transition-colors hover:border-foreground"
                >
                  <span className="mx-auto mb-3.5 grid h-17.5 w-14 place-items-center rounded-control bg-sunk text-xs font-bold text-muted-foreground">PDF</span>
                  <b className="block type-section">Choose your resume</b>
                  <span className="type-meta text-muted-foreground">PDF, up to {maxMb} MB</span>
                </button>
              )}
              <div className="mt-4 flex flex-col gap-2 type-meta text-muted-foreground">
                {(guest
                  ? ["No account yet. Your WhatsApp number, only when you send.", "Not signed in within a day? I delete the file."]
                  : ["Nothing goes to a company until you swipe right on its job.", "Private to you. Replace it any time from your profile."]
                ).map((promise) => (
                  <span key={promise} className="flex items-center gap-2.5">
                    <Tick />
                    {promise}
                  </span>
                ))}
              </div>
              {error ? <FieldError className="mt-4">{error}</FieldError> : null}
              {limited ? (
                <p role="alert" className="m-0 mt-4 box-border flex flex-col gap-1 rounded-card border border-dashed border-line-strong px-4 py-3.5 type-body">
                  <span>{limited}</span>
                  {whatsappUrl ? <span className="type-meta text-muted-foreground">Or send it on WhatsApp now. I read it there too.</span> : null}
                </p>
              ) : null}
              <div className="mt-auto flex flex-col gap-2 pt-6">
                {limited && whatsappUrl ? (
                  <a href={whatsappUrl} className={cn(buttonVariants({ variant: "primary", size: "xl" }), "w-full")}>
                    Send it on WhatsApp
                  </a>
                ) : (
                  <Button variant="primary" size="xl" className="w-full" disabled={!file || Boolean(limited)} onClick={() => void read()}>
                    Read it
                  </Button>
                )}
                {whatsappUrl && !limited ? (
                  <a href={whatsappUrl} className={cn(buttonVariants({ variant: "quiet", size: "text" }), "h-11 self-center underline underline-offset-4")}>
                    Or send it on WhatsApp
                  </a>
                ) : null}
                {signOut ? <div className="flex justify-center">{signOut}</div> : null}
              </div>
            </ScreenBody>
          </motion.div>
        ) : (
          <motion.div key="reading" className="flex min-h-0 flex-1 flex-col" {...slide}>
            <ScreenBody>
              <WingmanLine expression="read">Reading…</WingmanLine>
              <h1 className="m-0 type-heading">Getting to know you</h1>
              <ResumePaper scanning={!reduced} />
              <ul className="m-0 mt-6 flex list-none flex-col gap-2.5 p-0" aria-live="polite">
                {found.map((item, i) => {
                  const done = i < landed && item.fact != null;
                  return (
                    <li key={item.label} className={cn("flex items-center gap-3 type-body transition-colors duration-300", done ? "text-foreground" : "text-muted-foreground")}>
                      <Tick waiting={!done} />
                      <span>{done ? item.fact : item.label}</span>
                    </li>
                  );
                })}
              </ul>
              <p className="m-0 mt-auto pt-6 text-center type-meta text-muted-foreground" aria-live="polite">
                {slow ? "Almost there. Long resumes take a little longer." : "Usually under 20 seconds."}
              </p>
            </ScreenBody>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/** The page being read (journey `.paper`): lines of text and an orange band sweeping down it. */
function ResumePaper({ scanning }: { scanning: boolean }) {
  const lines = ["h", "", "w-4/5", "", "w-7/10", "h-gap", "", "w-17/20", "", "w-3/5"];
  return (
    <div aria-hidden="true" className="relative mx-auto mt-6 box-border h-62.5 w-50 flex-none overflow-hidden rounded-control bg-surface px-4 py-5 shadow-lift">
      {lines.map((line, i) =>
        line.startsWith("h") ? (
          <i key={i} className={cn("mb-3.5 block h-3 rounded-tag bg-line-strong", line === "h-gap" ? "mt-3.5 w-2/5" : "w-3/5")} />
        ) : (
          <i key={i} className={cn("mb-2.25 block h-1.75 rounded-tag bg-sunk", line || "w-full")} />
        ),
      )}
      {scanning ? (
        <motion.div
          className="absolute inset-x-0 h-11 border-0 border-b-2 border-solid border-primary bg-primary/15"
          initial={{ top: -44 }}
          animate={{ top: 250 }}
          transition={{ duration: 1.5, ease: ease.calm, repeat: Infinity }}
        />
      ) : null}
    </div>
  );
}
