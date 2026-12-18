# CLAUDE.md — Wingman

Wingman is a governed AI agent that applies to jobs for a candidate after they swipe right. The goal: a right-swipe ends in a submitted application, end to end, with no human step. Built for the AgentForge hackathon (3 Oct 2026) with the production architecture from day 1: Next.js web + a separate Playwright worker, Postgres (Neon), pg-boss queue, files in Postgres behind a storage interface, Google auth.

ARCHITECTURE.md is the source of truth. If you must deviate, update it in the same change and say why. What to read for a task is fixed in "Docs and the token budget" below: a section, never a whole doc.

## How to work

1. One task per session, picked from the index `docs/TASKS.md`; its full entry is the file the index line links. Mark `[~]` on start and `[x]` when the "Done when" check passes, in the entry first, then on the index line.
2. Tasks touching more than 2 files: explore, write a short plan (files, order), then implement. One-line changes: skip the plan.
3. Run the "Done when" check yourself and paste real output. Never claim a pass without running it.
4. Before finishing: `npm run typecheck && npm run lint`. Fix only what you broke.
5. Small diffs. No refactors outside the task. No libraries beyond the stack unless the task says so.
6. Blocked twice on the same error: write the error, what you tried, and your best guess to `docs/BLOCKERS.md`, then ask.

## Branches and worktrees (several sessions at once)

`main` on GitHub is the only truth. Several sessions work at the same time, so every one follows this:

1. **Start:** `npm run branches`. It shows what is live, every worktree's work not yet on main, and files two worktrees both change. Then work in your own worktree on a fresh branch from origin/main (`git worktree add -b claude/<task> <path> origin/main`). Never edit in `autoapply-main` (shared), `wingman-cloudflare` (the live website) or `autoapply-worker` (the live worker): those only ever hold main.
2. **A file another worktree also changes** (the report lists it): say so to the owner before editing it; whoever lands second rebases and re-runs the checks.
3. **Land the same day:** `git rebase origin/main`, the task's checks plus `npm run typecheck && npm run lint`, then `git push origin HEAD:main` (fast-forward only; never force). Remove your worktree and branch once landed. Work not finished by the end of the day is pushed as a branch (`git push origin claude/<task>`) so nothing lives only on this laptop.
4. **Deploy only from main:** `npm run deploy` (scripts/deploy.ps1, docs/DEPLOY.md 3c) puts the website, the apply worker and the Naukri container on origin/main in a safe order. Never build or restart them by hand.
5. **Settings are not code:** a new env setting goes into `scripts/env-check.ts` in the same change, so a deploy without it stops instead of silently turning a feature off.
6. **Weekly:** `npm run branches -- --clean` removes every worktree and branch whose work is on main and that holds nothing uncommitted.

## Docs and the token budget

The docs are read by section, never whole. Measured 3 Nov: ARCHITECTURE.md is ~24k tokens, a TDD ~12k, the old single task list was ~22k; a task needs ~10k of all that. Budget: **under 15k tokens of docs before the first edit**, and no doc read twice in a session.

Map (what each file is for, and when it is opened):

| File | Holds | Open when |
|---|---|---|
| `CLAUDE.md` | rules, process | always (loaded for you) |
| `docs/TASKS.md` | the index: every task, one linked line | picking the task; never for context |
| `docs/<feature>/TASKS.md`, `docs/tasks/<phase>.md` | full task entries: Do, Design links, Done when, Done line | the one entry you work on |
| `docs/<feature>/TDD.md` | the feature's design | only the sections the entry's Design line links |
| `docs/ARCHITECTURE.md` | source of truth | only the sections the entry or the TDD names |
| `docs/PRD.md` | why the product exists, scope | writing a TDD, or a scope question |
| `docs/DESIGN.md`, `design/` | the UI spec | UI tasks only |
| `docs/INGEST_CONTRACT.md`, `docs/DEPLOY.md` | ingest rules, deploy | a task that touches them |

Read order for a task, and stop as soon as you have what the task needs:

1. The task's entry (follow the link on its index line). Its Do line names the files; its Design line names the sections.
2. The sections it links, by heading: find the heading (`grep -n '^### 4.5'`), read that line range, nothing past the next heading.
3. The ARCHITECTURE sections those name, the same way.
4. The files the Do line names. If it names none, send an Explore subagent with the entry as its whole brief and take back paths and line numbers, not file contents.

Never: read a whole TDD, ARCHITECTURE.md or a task history "for context"; re-read a file you already have; paste a file into the conversation to summarize it.

## Design to tasks (the dev process)

Design docs and the task list are one process. No OpenSpec or other change-folder system: at this size (one owner, one agent session at a time) ARCHITECTURE.md is the spec, the TDD is the design, the task entry is the unit of work.

1. **A TDD before the work** for any phase or feature that needs research or touches more than two modules, in `docs/<feature>/TDD.md`, with the sections `docs/naukri/TDD.md` has: goals and non-goals, facts the design rests on, options and decision, architecture (components, queues, data model, state, sequences, checks, security, failures, observability, code map, env), UI, API, testing, rollout, risks, a pointer to the tasks, decisions closed with the owner, sources. Numbered headings, because tasks link to them. Tasks under two files need no TDD.
2. **Tasks beside the TDD, in `docs/<feature>/TASKS.md`**, one full entry per task under an anchor (`<a id="k1"></a>`): ID, title, a "Do" line that names the files, a "Design:" line linking the TDD sections it builds, a testable "Done when", and the `Done <date>:` line once it lands. The index `docs/TASKS.md` gets one linked line (`- [ ] [K1 — title](naukri/TASKS.md#k1)`), nothing more. Phases without a TDD keep their entries in `docs/tasks/<phase>.md` the same way. Neither file copies the design.
3. **The task that makes a decision updates ARCHITECTURE.md in the same change.** The TDD never becomes a second source of truth; once a decision is in ARCHITECTURE.md the TDD is history.
4. **A landed task gets a `Done <date>:` line** in its entry: date, what was measured (numbers), what changed (paths), three lines at most. The Done-when output is pasted in the session, not in the doc. That line is the record; nothing else about the session is written anywhere.

Writing back is as cheap as reading: a Done line, a status tick in two places, an ARCHITECTURE section when a decision changed, a `docs/BLOCKERS.md` entry of ten lines (error, tried, best guess) when blocked twice. No session notes, no summaries, no restating the task.

Agents: one session per task, fresh context each time (the entry carries everything). Subagents only for reading (Explore, a narrow brief, paths back) or for an independent check the task names; never to re-derive what the entry already says. Reconsider change folders only if a second developer or parallel agent sessions work the same phase at once.

## Stack (do not swap)

Next.js 16 App Router (no proxy or middleware; ARCHITECTURE §6.30) · Cloudflare Workers through `@opennextjs/cloudflare` · TypeScript strict · Tailwind + shadcn/ui · Framer Motion · Prisma + Postgres (Neon) · pg-boss · Playwright (Chromium) · Auth.js v5 + Google · `lib/storage.ts` (Postgres FileBlob driver; S3 later) · OpenAI Chat Completions (`gpt-4o-mini`, `OPENAI_MODEL` to override), or Gemini with `LLM_PROVIDER=gemini` (ARCHITECTURE §8; embeddings stay on OpenAI) · Zod · pdf-parse · tsx.

## Commands

```
npm run dev            # web, http://localhost:3000
npm run worker         # pg-boss worker (apply + ingest) — must be running for swipes to do anything
npm run ingest -- --days 7
npm run seed           # upsert Company rows
npm run typecheck && npm run lint
npx prisma migrate dev --name <name>
npx prisma studio
npx playwright test
```

## Hard rules (enforced in code, never only in prompts)

- Submit on a real job form ONLY when: the user right-swiped that job, `profile.isTest === false`, and `governance.check('submit')` passes. Test profiles (`isTest === true`) may only run against this app's own mock forms, `/mock/greenhouse`, `/mock/naukri` and `/mock/foundit`; the runner blocks any other URL for them.
- Guess and send (owner, 4 Nov): an application goes out rather than waiting on the user. A required question nothing else answers gets the agent's best guess from the resume, profile, the user's own answers and the job (`modules/apply/guess.ts`, ARCHITECTURE 6.19), source `guessed`, shown as "Best guess" with its reason; a guess is never reused as the user's own answer. Never guessed: identity documents and numbers, date of birth, criminal record, signatures, EEO, and marks (CGPA, percentages, grades; owner, 18 Dec: asked once, then reused). Every filled value carries `source`: `resume | user | matched | derived | ai_draft | default | guessed` (`matched` = the user's answer to another wording, verified for this job; `derived` = proven by the profile/resume, with the evidence as basis). Only `cover_letter`, `free_text` and essay questions (`modules/apply/essay.ts`, drafted from the resume and job only, without a permission question first; a user who answered No to `accept_ai_essays` writes them) may be `ai_draft`, max `max_ai_drafts_per_application` per application.
- Sensitive keys (`current_ctc expected_ctc salary_expectation notice_period work_authorization needs_sponsorship willing_to_relocate`) are never AI-drafted: pay and notice come from onboarding's standing answers; a per-job authorization, sponsorship or relocation question nothing settles is guessed from citizenship, the job's country and the user's answers (guess and send).
- EEO keys default to "Decline to answer". Never guess gender, race, veteran or disability.
- Required privacy-notice, "my answers are true" and arbitration acknowledgements are ticked only under the user's standing permission (`accept_acknowledgements` = Yes, asked once; owner 12 Dec: the sign-in sheet's visible line saying Wingman ticks these counts as that ask, ARCHITECTURE 6.18); without it each is asked. Marketing opt-ins and certifications of facts (work authorization, age, record) are never auto-ticked. See `modules/apply/acknowledgement.ts`.
- Every governance check writes an `ApplicationEvent`. Blocked runs end in `status = blocked` with the rule name.
- Jobs come from public, no-login job APIs (Greenhouse, Lever, Ashby, SmartRecruiters, Keka, Workday, Zoho Recruit) and, from Phase K on, Naukri: its listings by our own shared, signed-out reader (owner, 27 Nov), its applies and LinkedIn through the user's own signed-in account (ARCHITECTURE §6.20). Phase K starts only after Phase J is done (T94–T97: Lever, SmartRecruiters and Keka in `APPLY_BOARDS`, the board report written). Signed-in sources (owner, 23 Nov, "the myjobb way"; ARCHITECTURE §6.20): the user connects from our app with their mobile number and the code the site texts them (OTP connect), and the agent enters those two on the site's own login page in a browser we run; never a password. LinkedIn has no code login (owner, 19 Dec): the user signs in on LinkedIn's own login page streamed to them and types their own email and password there themselves; the stream passes the keystrokes to that page only, and nothing typed is stored, logged or screenshotted; the agent never types a password. The code is kept in memory only for that sign-in: never stored, logged, reused or sent anywhere but the site's page. The number is kept sealed, like the session, for the next connect, and deleted on Disconnect. Where the site shows a check, that step is the user's, on the site's page streamed to them (or in a window on a computer with a screen); we never store, log, record or screenshot the login pages. We keep the connected session sealed and keep it alive with the site's own refresh until the user disconnects; a refused refresh is `needs_signin`, never a sign-in by us. Every request for a user's signed-in site leaves through that user's own residential proxy, never a worker's own address. We read only job listings and the user's own profile, never other people's profiles or messages. The shared reader (owner, 27 Nov: Naukri's jobs are sourced like an ATS board's; ARCHITECTURE §6.20 "Shared reader") is one Chrome window of ours, signed out, through a residential proxy address of its own and never a user's: it opens Naukri's own pages and takes what the page's own script fetched, never makes the page's signature, never answers a check (it stops and stays paused), never signs in and never touches a user's account; its caps are `shared_readers` in `config/rules.json`. LinkedIn's jobs come the same way (owner, 19 Dec): its public signed-out job search, Easy Apply only, read by the shared reader; a user's LinkedIn account only applies.
- Employer accounts (Phase V, ARCHITECTURE 6.24): the agent makes one password per user for employer accounts (Workday and the like), stores it encrypted (`modules/accounts`, `ACCOUNTS_KEY`, the only code that decrypts it), types it only on the employer's own sign-up and sign-in pages, and shows it to the user in Account. It is never logged, never in an event, never in a screenshot. This is not the user's own password, which the rule on signed-in sources above still covers.
- No data in local files: companies, jobs, profiles, answers, applications → Postgres; resumes, screenshots → `lib/storage.ts` (FileBlob table; never the filesystem). Only `lib/storage.ts` touches `FileBlob`. Temp files for Playwright uploads are deleted in `finally`.
- Resumes are personal data: never log resume text, phone numbers or emails.

## Code conventions

- Modules in `src/modules/<name>` export through `index.ts`; imported by both `src/app/api/*` and `src/worker/*`. Modules never import from `app/`.
- Playwright code lives only under `src/modules/apply` and runs only in the worker process. API routes enqueue; they never launch a browser.
- All LLM calls go through `lib/llm.ts callJson(schema, system, user, {cacheKey})`. JSON-only prompts validated with Zod. No direct OpenAI or Gemini calls outside `lib/llm.ts`.
- Field mapping order: synonym regex → `FieldMappingCache` → LLM (then write cache). Standard fields must map without the LLM.
- The runner is stateless and re-runnable from the job URL. Never hold a browser open while waiting for the user.
- Errors: catch at the runner level; `attempt < max_attempts` → `retry` event + re-enqueue; else `failed` + `error` + `error` event. Browser closed in `finally`.
- Prisma `Json` columns: parse/validate with Zod in the module; UI never touches raw JSON.
- Dates stored in UTC; UI shows "x days ago".

## UI rules

- Mobile-first at 390px; centered, max-width 480px on desktop for feed and onboarding.
- The owner's design in `design/` is the spec: every screen matches it exactly, light and dark (colours, type, sizes, radii, shadows, motion). See `docs/DESIGN.md`.
- shadcn/ui components, tokens in `src/app/globals.css`, one accent color (lime, a fill only), no gradients, no emoji in UI.
- Every screen has loading, empty and error states.
- Feed card as in `design/feed.html`: company tile and name, posted time, role, "Why it fits", location and experience chips, lime match badge. Right = apply, left = skip, keyboard ← → too.
- Status in ink and lime only, as the design shows it: in progress = segmented progress plus the stage in words (animated); needs_input = lime "Needs you"; submitted = ink check, "Sent"; failed, blocked, cancelled = "Didn't go through", dashed outline with the reason.
- Source badges as in `design/detail.html` (icon plus outline): resume · you · you · reused · worked out · default solid, AI draft dashed. Reused, worked-out and drafted answers also show why (their basis).

## Testing

- `scripts/*-test.ts` and `*-smoke.ts` are the backend checks; each prints a PASS/FAIL line.
- `tests/smoke.spec.ts` is the end-to-end test on a test profile and the mock form (stretch T22).
- Every application runs in the stealthy Chrome, a visible window, so the worker that applies needs a screen: a computer's, or Xvfb in the screen image (`Dockerfile.worker --target screen`); the default Docker image has none and reads jobs only.

## Env

See `docs/ARCHITECTURE.md` §11. Never commit `.env`. Web uses `DATABASE_URL` (pooled); migrations and pg-boss use `DIRECT_URL`.

## Definition of done for the demo

`docs/PRD.md` §10. If a change makes the demo path (one real Greenhouse job with the presenter's real profile) less reliable, do not make it.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
