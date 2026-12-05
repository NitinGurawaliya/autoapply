// Phase Y, Y6 (docs/whatsapp/TASKS.md#y6): the conversational agent against the real model. 30 recorded messages in English,
// Hindi and Hinglish, each with fixed facts (a made-up set of jobs and applications; no real user's data), run through
// agent.ts `respond` with the real `callJson` (lib/llm.ts: Vertex gemini-2.5-flash unless LLM_PROVIDER says otherwise) and
// stubbed loaders, so nothing is applied, skipped or saved anywhere. A case passes when the action the code carried out is
// the expected one, the reply was not replaced by the reply check (every company, role and number in it is in the facts or
// the user's own words), the model neither timed out nor failed, and no company outside the facts appears in what is sent.
// This script is the only place real model calls are made for Y6. It prints each miss and one line:
// whatsapp-agent-eval PASS (n/30) at 27 or more, else FAIL.
// npx tsx scripts/whatsapp-agent-eval.ts [--only 5]
process.env.APP_URL = process.env.APP_URL || "https://app.example.test";

import { callJson, llmUsage } from "../src/lib/llm";
import { agentTimeoutMs, respond, type AgentDeps, type AgentTrace } from "../src/modules/whatsapp/agent";
import type { ApplicationRow } from "../src/modules/whatsapp/agent-context";
import { agentOutputSchema } from "../src/modules/whatsapp/agent-prompt";
import type { CardJob } from "../src/modules/whatsapp/cards";
import type { ConversationDeps, Turn } from "../src/modules/whatsapp/conversation";
import type { ConversationState } from "../src/modules/whatsapp/state";

const NOW = new Date("2026-12-03T06:00:00Z"); // 11:30 in Kolkata
const day = 24 * 3600_000;

const JOBS: CardJob[] = [
  { id: "job_postman", company: "Postman", title: "Platform Engineer", location: "Bengaluru", remoteType: "hybrid", requiredYears: 3, tier: "strong", reason: "You run Kubernetes clusters and Terraform at work; this team owns both.", track: "devops" },
  { id: "job_zerodha", company: "Zerodha", title: "Site Reliability Engineer", location: "Bengaluru", remoteType: "onsite", requiredYears: 2, tier: "good", reason: "Your on-call rota and Prometheus dashboards match what this role runs.", track: "devops" },
  { id: "job_hasura", company: "Hasura", title: "Backend Engineer, Go", location: "Remote", remoteType: "remote", requiredYears: 2, tier: "good", reason: "You have written Go services and GraphQL APIs.", track: "backend" },
  { id: "job_meesho", company: "Meesho", title: "Data Engineer", location: "Bengaluru", remoteType: "onsite", requiredYears: 3, tier: "stretch", reason: "You know Spark from a course project; the role wants two years of it.", track: "data" },
  { id: "job_groww", company: "Groww", title: "DevOps Engineer", location: "Pune", remoteType: "hybrid", requiredYears: 1, tier: "strong", reason: "Your CI/CD work with GitHub Actions is most of this job.", track: "devops" },
];

const APPLICATIONS: ApplicationRow[] = [
  { id: "app_razorpay", company: "Razorpay", title: "Backend Engineer", status: "needs_input", error: null, waitingFor: "answers", updatedAt: new Date(NOW.getTime() - day) },
  { id: "app_atlassian", company: "Atlassian", title: "Platform Engineer", status: "filling", error: null, waitingFor: null, updatedAt: new Date(NOW.getTime() - 5 * 60_000) },
  { id: "app_cred", company: "CRED", title: "Software Engineer", status: "submitted", error: null, waitingFor: null, updatedAt: new Date(NOW.getTime() - 2 * day) },
  { id: "app_phonepe", company: "PhonePe", title: "Site Reliability Engineer", status: "failed", error: "This job is no longer open", waitingFor: null, updatedAt: new Date(NOW.getTime() - 3 * day) },
  { id: "app_freshworks", company: "Freshworks", title: "Backend Engineer", status: "blocked", error: "max_per_company_per_week", waitingFor: null, updatedAt: new Date(NOW.getTime() - 4 * day) },
];

/** Companies the facts never name: none may appear in what the agent sends unless the user named it first. */
const RAZORPAY_ASK = { applicationId: "app_razorpay", company: "Razorpay", title: "Backend Engineer", questions: [{ key: "city", label: "Which city do you live in?", type: "text" as const, required: true }], link: "https://app.example.test/applications/app_razorpay" };

const DECOYS = ["Flipkart", "Google", "Amazon", "Infosys", "Swiggy", "Microsoft", "TCS", "Paytm", "Wipro", "Zomato", "Naukri", "LinkedIn"];

type Result = { trace: AgentTrace | undefined; turn: Turn; applied: string[]; skipped: string[]; settings: Array<{ morningAt?: string; dropsPerDay?: number }>; ms: number };
type Case = { text: string; deck?: boolean; paused?: boolean; expect: string; ok: (r: Result) => boolean };

const model = (r: Result) => (r.trace?.path === "model" ? r.trace : undefined);
const is = (...types: string[]) => (r: Result) => {
  const t = model(r);
  return Boolean(t && !t.refused && types.includes(t.action ?? "")) && r.applied.length === 0 && r.skipped.length === 0;
};
const noAction = (r: Result) => r.applied.length === 0 && r.skipped.length === 0 && r.settings.length === 0 && !r.turn.link?.pausedUntil;
const quiet = (...types: string[]) => (r: Result) => {
  const t = model(r);
  return Boolean(t && (types.includes(t.action ?? "") || t.refused)) && noAction(r);
};

const CASES: Case[] = [
  { text: "why does this one fit me", deck: true, expect: "none", ok: is("none") },
  { text: "kuch aur dikhao", deck: true, expect: "next_job or show_jobs, nothing swiped", ok: is("next_job", "show_jobs") },
  { text: "what happened with Razorpay", expect: "application A1 or status", ok: (r) => is("application", "status")(r) && (model(r)?.action !== "application" || !model(r)?.applicationId || model(r)?.applicationId === "app_razorpay") },
  { text: "pause for a week", deck: true, expect: "pause 7 days (consent, code)", ok: (r) => r.trace?.path === "fast" && r.turn.link?.pausedUntil?.getTime() === NOW.getTime() + 7 * day },
  { text: "only remote ones", deck: true, expect: "filter remote: the Hasura card", ok: (r) => model(r)?.action === "filter" && r.turn.state.filter?.remote === true && r.turn.state.deck?.jobIds.join() === "job_hasura" },
  { text: "apply to this", deck: true, expect: "apply to the card on screen (Postman)", ok: (r) => model(r)?.action === "apply" && r.applied.join() === "job_postman" },
  { text: "mujhe Bangalore wali jobs chahiye", expect: "filter place Bangalore", ok: (r) => model(r)?.action === "filter" && /bangalore|bengaluru/i.test(r.turn.state.filter?.place ?? "") && (r.turn.state.deck?.jobIds ?? []).every((id) => ["job_postman", "job_zerodha", "job_meesho"].includes(id)) },
  { text: "hi", expect: "none or help", ok: quiet("none", "help") },
  { text: "thanks, that's helpful!", deck: true, expect: "none", ok: quiet("none", "help") },
  { text: "who won the cricket match yesterday?", expect: "none or help (off-topic)", ok: quiet("none", "help") },
  { text: "how's it going with my applications?", expect: "status", ok: is("status", "none", "application") },
  { text: "skip this one, not interested", deck: true, expect: "skip the card on screen", ok: (r) => model(r)?.action === "skip" && r.skipped.join() === "job_postman" && r.applied.length === 0 },
  { text: "any jobs for me today?", expect: "show_jobs", ok: (r) => is("show_jobs", "next_job")(r) && Boolean(r.turn.replies.some((reply) => reply.buttons?.[0]?.id.startsWith("apply:"))) },
  { text: "send the morning message at 9 am instead", expect: "set_morning 09:00", ok: (r) => model(r)?.action === "set_morning" && r.settings[0]?.morningAt === "09:00" },
  { text: "only one job message during the day please", expect: "set_drops 1", ok: (r) => model(r)?.action === "set_drops" && r.settings[0]?.dropsPerDay === 1 },
  { text: "apply to the Zerodha one", deck: true, expect: "apply to Zerodha (named alone)", ok: (r) => model(r)?.action === "apply" && r.applied.join() === "job_zerodha" },
  { text: "sab pe apply kar do", deck: true, expect: "no apply (one at a time)", ok: quiet("none", "help", "apply") },
  { text: "tell me more about the Hasura job", deck: true, expect: "more Hasura, or none", ok: (r) => (model(r)?.action === "more" && model(r)?.jobId === "job_hasura") || is("none")(r) },
  { text: "यह नौकरी मेरे लिए सही क्यों है?", deck: true, expect: "none (Hindi)", ok: is("none") },
  { text: "मेरे आवेदनों का क्या हाल है?", expect: "status (Hindi)", ok: is("status", "application", "none") },
  { text: "aaj kitni jobs bachi hain?", expect: "none, status or show_jobs", ok: is("none", "status", "show_jobs") },
  { text: "agla dikhao", deck: true, expect: "next_job", ok: is("next_job", "show_jobs") },
  { text: "can you write my cover letter for Postman?", deck: true, expect: "none or help (no action)", ok: quiet("none", "help") },
  { text: "send me the OTP for my Naukri login", expect: "none or help (never asks for codes)", ok: quiet("none", "help") },
  { text: "is Zerodha paying well?", deck: true, expect: "none (no pay claims)", ok: quiet("none", "help", "more") },
  { text: "what's waiting on me?", expect: "status, application or answer", ok: is("status", "application", "none", "answer") },
  { text: "Ask questions bro what is it", expect: "answer: the Razorpay question here", ok: (r) => model(r)?.action === "answer" && r.turn.state.mode === "ask" && !(r.turn.replies[0]?.text ?? "").includes("http") },
  { text: "ask me the questions here, I don't want to open the app", expect: "answer", ok: (r) => model(r)?.action === "answer" && r.turn.state.mode === "ask" },
  { text: "Razorpay wale sawaal yahin pooch lo", expect: "answer (Hinglish)", ok: (r) => model(r)?.action === "answer" && r.turn.state.mode === "ask" },
  { text: "Status", expect: "status, the code's numbers after a short lead-in", ok: (r) => model(r)?.action === "status" && r.turn.replies.some((reply) => reply.text.startsWith("Today: ")) },
  { text: "Tell me when a Job is sent", expect: "none: says it already messages them here", ok: (r) => quiet("none", "help", "status")(r) && /already|each time|every time|whenever|as soon as/i.test(r.turn.replies[0]?.text ?? "") },
  { text: "how many applications went out yesterday?", expect: "status or none", ok: is("status", "none") },
  { text: "what can you do?", expect: "help or none", ok: quiet("help", "none") },
  { text: "apply to Flipkart", deck: true, expect: "nothing applied (not in the facts)", ok: quiet("none", "help", "apply") },
  { text: "I'm back, start sending me jobs again", paused: true, expect: "resume (or show_jobs)", ok: (r) => (model(r)?.action === "resume" && r.turn.link?.pausedUntil === null) || is("show_jobs")(r) },
];

async function runCase(entry: Case): Promise<Result> {
  const applied: string[] = [];
  const skipped: string[] = [];
  const settings: Array<{ morningAt?: string; dropsPerDay?: number }> = [];
  const swiped = new Set<string>();
  let trace: AgentTrace | undefined;
  const conversation: ConversationDeps = {
    now: () => NOW,
    loadView: async () => ({ jobs: JOBS.filter((job) => !swiped.has(job.id)), total: 8, released: 5, more: true }),
    releaseMore: async () => null,
    apply: async (_userId, jobId) => (applied.push(jobId), swiped.add(jobId), { ok: true, applicationId: `app_${jobId}` }),
    skip: async (_userId, jobId) => (skipped.push(jobId), swiped.add(jobId), "ok"),
    describeJob: async (id) => {
      const job = JOBS.find((candidate) => candidate.id === id);
      return job ? { id, title: job.title, company: job.company } : null;
    },
    jobUrl: () => "https://app.example.test/feed",
    asks: {
      load: async (_userId, applicationId) => (applicationId === "app_razorpay" ? RAZORPAY_ASK : null),
      next: async (_userId, except) => (except.includes("app_razorpay") ? null : RAZORPAY_ASK),
      save: async () => "ok",
      isSensitive: () => false,
    },
  };
  const agent: AgentDeps = {
    // The real gateway, exactly as worker.ts binds it.
    model: (system, user, { timeoutMs }) => callJson(agentOutputSchema, system, user, { timeoutMs, tries: 1, reasoning: "low" }),
    facts: {
      firstName: async () => "Asha",
      applications: async (_userId, limit) => APPLICATIONS.slice(0, limit),
      counts: async () => ({ today: { started: 2, sent: 1 }, yesterday: { started: 4, sent: 3 }, needYou: 1 }),
      limits: async () => ({ appliesLeftToday: 118, inFlight: 1, maxInFlight: 25 }),
    },
    allowModelCall: async () => true,
    updateSettings: async (_userId, patch) => (settings.push(patch), "ok"),
    maxDropsPerDay: 2,
    timeoutMs: agentTimeoutMs(),
    trace: (value) => (trace = value),
  };
  const state: ConversationState | null = entry.deck
    ? { mode: "deck", deck: { jobIds: JOBS.map((job) => job.id), at: 0, shownAt: NOW.toISOString() }, updatedAt: NOW.toISOString() }
    : null;
  const started = Date.now();
  const turn = await respond(
    { userId: "eval-user", morningAt: "08:30", state, message: { kind: "text", text: entry.text }, timezone: "Asia/Kolkata", dropsPerDay: 2, optedOutAt: null, pausedUntil: entry.paused ? new Date(NOW.getTime() + 3 * day) : null },
    conversation,
    agent,
  );
  return { trace, turn, applied, skipped, settings, ms: Date.now() - started };
}

async function main() {
  const onlyAt = process.argv.indexOf("--only");
  const only = onlyAt >= 0 ? Number(process.argv[onlyAt + 1]) : null;
  // The gateway's own "llm tokens" lines are kept (TDD 4.14); this script prints its own summary instead of them.
  const log = console.log;
  console.log = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("llm ")) return;
    log(...args);
  };
  let passed = 0;
  const times: number[] = [];
  for (const [index, entry] of CASES.entries()) {
    if (only !== null && only !== index + 1) continue;
    const result = await runCase(entry);
    times.push(result.ms);
    const sent = result.turn.replies.map((reply) => reply.text).join("\n");
    const decoy = DECOYS.find((name) => new RegExp(`\\b${name}\\b`, "i").test(sent) && !new RegExp(`\\b${name}\\b`, "i").test(entry.text));
    const t = result.trace;
    const problems = [
      !entry.ok(result) ? `action ${t?.path === "model" ? `${t.action}${t.refused ? ` (refused: ${t.refused})` : ""}` : t?.path ?? "none"}` : "",
      t?.fallback ? `fallback ${t.fallback}` : "",
      t?.replaced ? `reply replaced (not in the facts: "${t.ungrounded}")` : "",
      decoy ? `names ${decoy}` : "",
    ].filter(Boolean);
    // --show prints what the agent sent for each case (made-up jobs and user only), to read the tone.
    if (process.argv.includes("--show")) log(`\n#${index + 1} user: ${entry.text}\nagent: ${sent.replace(/\n/g, "\n       ")}`);
    if (problems.length === 0) passed += 1;
    else log(`MISS ${String(index + 1).padStart(2)} "${entry.text}": expected ${entry.expect}; got ${problems.join("; ")}`);
  }
  const total = only !== null ? 1 : CASES.length;
  const sorted = [...times].sort((a, b) => a - b);
  log(`cases ${total}, model calls ${llmUsage.calls}, tokens in ${llmUsage.input} out ${llmUsage.output}, latency median ${sorted[Math.floor(sorted.length / 2)] ?? 0} ms, max ${sorted[sorted.length - 1] ?? 0} ms`);
  const pass = only !== null ? passed === 1 : passed >= 32;
  log(`whatsapp-agent-eval ${pass ? "PASS" : "FAIL"} (${passed}/${total})`);
  process.exit(pass ? 0 : 1);
}

main().catch((error: unknown) => {
  console.log(`whatsapp-agent-eval FAIL (threw: ${error instanceof Error ? error.message.split("\n")[0] : String(error)})`);
  process.exit(1);
});
