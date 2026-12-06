# Wingman — product context for marketing

Written 22 Nov 2026 from the PRD, README, task log and governance config. Everything here is what the product does today or is designed and in progress; nothing is aspirational unless marked so. Hand this to whoever is working on positioning, channels and launch.

## 1. What it is, in one line

Upload your resume once, swipe right on jobs, and a governed AI agent applies for you: every answer traceable to its source, every step logged, nothing submitted without your swipe.

## 2. The problem it solves

- Applying to one job on an ATS form (Greenhouse, Lever, Ashby, Workable, Keka...) takes 10–20 minutes of repetitive typing.
- Early-career engineers in India send 100–400 applications per job-search cycle.
- Existing auto-apply bots spam and invent facts. Recruiters and ATS vendors now actively filter them out, so the bots hurt the candidates using them.

The pitch is therefore not "apply to 1,000 jobs". It is "apply only to jobs you chose, with answers that are true, and see exactly what was sent".

## 3. Who it is for

- Primary: Indian software engineers with 0–5 years of experience, applying to startups and global companies that hire through public ATS job boards.
- They are mobile-first (the app is a PWA designed at 390 px, light and dark), and they already know the swipe gesture from dating apps.
- Secondary, later: candidates abroad (the matcher already tags eligibility for working outside India, and standing answers cover sponsorship, relocation and citizenship).

## 4. How it works for the user (the actual flow)

1. Sign in with Google.
2. Upload a PDF resume. The agent reads name, contact, links, experience, education, skills, years of experience. The user checks and edits.
3. One short profile screen: current and expected CTC, notice period, preferred countries, and work authorization and sponsorship only if a country outside their own is picked. Asked once, saved to an "answer bank".
4. The feed: each day the agent reveals a daily set of 12 picks, four at a time, then the full ranked feed. Each card shows company, role, location, experience, posted time, a lime match badge and a two-line "Why it fits".
5. Swipe right = apply, left = skip (keyboard arrows on desktop).
6. A worker opens the real job form in a real Google Chrome window, maps every field, fills it from the profile and answers, uploads the resume, and submits.
7. "Guess and send": a required question nothing answers gets the agent's best guess from the resume, profile, previous answers and the job, labelled "Best guess" with its reason. Only what must never be guessed (identity documents and numbers, date of birth, criminal record, signatures, EEO questions) pauses the run as "Needs you", answered in the app or from a push notification. A question is never asked twice.
8. Tracking: live progress per application, then every filled field with its value and source, screenshots, and the full event log.

## 5. What makes it different (the positioning raw material)

**Governance enforced in code, not in a prompt.** This is the core claim and it is literally true in the codebase:
- Submit only after the user's right swipe. The agent never picks jobs on its own.
- Never invent a fact. Every filled value carries a source badge: resume, you, reused (your earlier answer, verified for this job), worked out (proven by your profile, evidence shown), default, best guess (with its reason), or AI draft. Only cover letters, free-text and essay questions may be AI-drafted, from the resume and job only, at most 3 per application, and the user can switch AI essays off entirely.
- Pay, notice period, work authorization, sponsorship and relocation are never AI-drafted.
- EEO questions (gender, race, veteran, disability) default to "Decline to answer" and are never guessed.
- Privacy-notice and "my answers are true" boxes are ticked only under the user's standing permission; marketing opt-ins are never auto-ticked.
- Limits in config: minimum match score 40, up to 120 applications a day, at most 3 per company per week, no duplicate role, 25 in flight at once.
- Every rule check writes an audit event. A blocked run says which rule blocked it.

**Looks like a person to the job board.** Each application runs in a real Google Chrome window (SeleniumBase in CDP mode, driven by Playwright), so Greenhouse, Ashby, Workable and others see a normal browser and their bot checks stay silent. A puzzle that still appears is left for the user, never solved by the agent. This is why the product can honestly say "we do not get your applications filtered".

**Relevance over volume.** Jobs are tagged by country, remote type, experience band, function, track and seniority, scored 0–100 with a reason and semantic matching with embeddings. The feed shows only jobs in the user's experience band, level and field. Closed jobs drop out.

**Transparency as a feature.** The application detail page is a receipt: every field, its value, why that value, screenshots, the event log. No competitor shows this.

**Privacy.** Resumes and screenshots live in Postgres behind a storage interface, never on disk; resume text, phone numbers and emails are never logged. For Naukri and LinkedIn (planned) the user signs in themselves in a visible browser; the product never sees a password or OTP.

## 6. Competitors the team has in mind

Named in the PRD: Tsenta, Sorce, Simplify. Also relevant in the category: LazyApply, Sonara, AIApply, Jobright, Massive, Huntr and Teal (trackers), and in India the portals themselves (Naukri, foundit, hirist, Instahyre, iimjobs). The intended wedge against all of them: "most bots spam; ours is governed", India-first, Android/mobile-first.

## 7. Current state (honest)

- Origin: built for the AgentForge hackathon (Bangalore, 3 Oct 2026) with the production architecture from day one, developed continuously since. Roughly 126 tasks landed, 48 open.
- Boards it applies on today, fully automatic: Greenhouse (including its emailed security code, entered in-app), Ashby, Workable, SmartRecruiters, Keka. Zoho Recruit: one real submit so far. Lever and Workday jobs are read and shown but not applied to yet.
- Jobs are ingested every few hours from the boards' public APIs, with daily discovery of new companies from a crawl index and board search pages.
- Deployment: web on Vercel (deploys on every push), database on Neon, a Docker worker on a home server that reads jobs. Applications are submitted by a worker on a desktop with a screen, because every application runs in a visible Chrome window. This means apply capacity is currently one machine, which matters for any launch plan.
- Not built: payments or pricing, a native mobile app (it is a PWA), resume tailoring per job (designed, Phase L), Naukri and LinkedIn through the user's own account (designed, Phase K), WhatsApp or browser-extension channels, an admin panel.
- No public domain is recorded in the docs; confirm with the owner whether there is a live URL and whether anyone outside the team has used it.

## 8. Growth mechanics already being designed (Phase U, started 22 Nov)

Share links: a public page per job with a preview card that works inside the LinkedIn or X feed. One tap on Apply goes straight to Google sign-in, through the two onboarding screens with that job kept in view, and the application is queued for that job with no second tap. The landed screen shows the agent working on that job with today's other picks underneath. A closed or non-fitting job shows similar open jobs instead of a dead end. The whole funnel is counted by source. This is the first intended acquisition loop: the owner, and later users, post one good job and the link does the onboarding.

Retention hook already built: the daily reveal (12 picks a day, released four at a time) and push notifications when an application needs the user.

## 9. Proof points the product can back up

- Onboarding from Google sign-in to first swipe in under 3 minutes (the demo criterion).
- A right swipe on a real Greenhouse job ends in a submitted application with a screenshot and a field-by-field receipt.
- A question is asked once and never again.
- One rule blocking a run can be shown live (match threshold, or a never-guessed question pausing the run).
- The owner applies with their own real resume and swipes right only on jobs they genuinely want. That is a usable founder story.

## 10. Things marketing cannot yet promise

- No numbers on applications sent per user, reply rates or interviews. Nothing has been measured with outside users as far as the docs show.
- Only the five boards above are applied on. A candidate whose target companies use Lever or Workday will see those jobs but the agent will not apply there.
- Apply throughput is limited by the one desktop worker.
- Naukri and LinkedIn are not connected yet. For India this is the biggest gap and should be framed as "coming" only if the owner confirms a date.

## 11. Open questions for the marketing conversation

- Launch shape: waitlist, invite-only beta, or open? Capacity argues for invite-only at first.
- Pricing: nothing exists. Free with a daily cap, or paid per month, is undecided.
- Brand: the name Wingman, one lime accent on ink, no gradients, no emoji in the UI. Whether that is final is the owner's call.
- First channel: the share-link loop on LinkedIn and X is already in design, so it is the natural first bet. College placement cells, r/developersIndia, Twitter tech-hiring threads and YouTube "I applied to 200 jobs" content are the obvious others.
- Trust messaging: the strongest angle is the one competitors cannot copy quickly, the receipt and the never-invent rule. Decide how loudly to lead with "governed" versus "swipe to apply".
