import { unseal } from "@/lib/sealed";
import { storage } from "@/lib/storage";
import { egressFor, onSiteDomain, siteStateKey } from "@/modules/sources";
import { startForwarder, type Forwarder } from "../proxy-forwarder";
import { call, DirectTransient, DirectUnsure, type DirectReply } from "./naukriDirect";
import { shapeOf } from "./naukriChat";

// Foundit's own apply requests, sent with the user's sealed Foundit session through the user's own residential proxy,
// with no browser (F5, docs/foundit/TDD.md 13.3, 13.7). Exactly what Foundit's job page sends (its apply component, read
// 14 Dec): Apply is `GET /job-detail/api/canJobApply?jobId=` (despite its name it APPLIES: a 200 is "Applied
// successfully"), and `POST /job-detail/api/jobApply` is only the step after a 400 (screening answers, the profile to
// use). No value of the page's own making is made here and a check is never answered. The runner decides every answer
// and status (runner.ts runFounditDirect); Foundit has no browser path yet, so anything not understood ends the run
// with its reason, never a guess that it was sent.

const FOUNDIT = "https://www.foundit.in";
const APPLY_PATH = "/job-detail/api/canJobApply";
const STEP_PATH = "/job-detail/api/jobApply";
/** The mock Foundit services (app/mock/foundit) for test profiles and tests: the same paths under this app. */
export const MOCK_FOUNDIT_PATH = "/mock/foundit";
export const FOUNDIT_APPLY_PATH = APPLY_PATH;
export const FOUNDIT_STEP_PATH = STEP_PATH;
const USER_AGENT = process.env.NAUKRI_DIRECT_UA?.trim() || "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
// Waits before the apply is sent again after no answer: Foundit answers a second Apply with DUPLICATE_APPLY when the
// first one went through, so sending it again never applies twice.
const RETRY_WAITS_MS = [2_000, 6_000];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Foundit's screening text box holds 150 characters (its textarea's maxLength). */
export const FOUNDIT_TEXT_MAX = 150;

type Cookie = { name: string; value: string; domain: string; expires: number };

export type FounditQuestion = { question: string; type: string; questionNumber: number };

/** What a Foundit apply reply says, by the page's own reading of it (its apply component's reply handler). */
export type FounditRead =
  | { kind: "sent"; evidence: string }
  | { kind: "already_applied" }
  | { kind: "questions"; questions: FounditQuestion[] }
  | { kind: "profiles"; profileId: number }
  | { kind: "again" }
  | { kind: "company_site" }
  | { kind: "profile_needed"; action: string }
  | { kind: "signed_out" }
  | { kind: "closed" }
  | { kind: "refused"; detail: string }
  | { kind: "unclear"; detail: string };

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A reply in a few words for an event: its status and shape, never a value. */
export function founditReplyShape(reply: DirectReply) {
  return `${reply.status} ${shapeOf(reply.json).slice(0, 160)}`;
}

/** Reads a canJobApply or jobApply reply the way Foundit's own page does. Pure; checked by scripts/foundit-direct-smoke.ts. */
export function readFounditReply(status: number, json: unknown): FounditRead {
  const top = record(json);
  const api = record(top?.apiResponse);
  if (status === 401) return { kind: "signed_out" };
  if (top === null) return status === 403 || status === 429 ? { kind: "refused", detail: `Foundit refused the request (${status})` } : { kind: "unclear", detail: `Foundit answered ${status} with no JSON` };
  if (status === 200) {
    const result = record(api?.result) ?? api;
    const action = text(record(result?.nextActionRequired)?.actionType);
    const job = record(result?.job);
    // The page sends the person on to the company's site for these; Foundit's own apply is not where it lands.
    if ((action === "APPLY_REDIRECT_STAGE_NONE" || action === "APPLY_REDIRECT_STAGE_ONE") && text(job?.redirectUrl)) return { kind: "company_site" };
    // Otherwise the page says "Applied successfully"; a profile nudge (VERIFICATION, UPDATE_*) comes after the apply.
    return { kind: "sent", evidence: `Foundit's apply answered 200${action ? ` (then asked: ${action})` : ""}` };
  }
  if (status === 400) {
    const code = text(api?.errorCode);
    if (code === "DUPLICATE_APPLY") return { kind: "already_applied" };
    const result = record(record(api?.payload)?.result);
    const next = text(result?.next);
    if (next === "SCREENING_QUESTIONNAIRE") {
      const raw = record(result?.screeningQuestionnaire)?.questions;
      const questions = Array.isArray(raw)
        ? raw.map(record).filter((entry): entry is Record<string, unknown> => entry !== null).map((entry) => ({ question: text(entry.question), type: text(entry.type), questionNumber: Number(entry.questionNumber) }))
        : [];
      if (questions.length === 0 || questions.some((entry) => !entry.question || !Number.isFinite(entry.questionNumber))) return { kind: "unclear", detail: "its screening questions came in a shape not read" };
      return { kind: "questions", questions };
    }
    if (next === "MULTIPLE_PROFILES") {
      const profiles = Array.isArray(result?.profiles) ? result.profiles.map(record) : [];
      const active = profiles.find((entry) => entry?.active);
      const id = Number(active?.id);
      return Number.isFinite(id) && id > 0 ? { kind: "profiles", profileId: id } : { kind: "unclear", detail: "it asked which profile, with none marked active" };
    }
    if (next === "APPLY_REDIRECT_STAGE_ONE") return { kind: "again" };
    if (next === "APPLY_REDIRECT_STAGE_NONE") return { kind: "company_site" };
    if (next === "INCOMPLETE_PROFILE") return { kind: "profile_needed", action: text(record(result?.nextActionRequired)?.actionType) || "INCOMPLETE_PROFILE" };
    if (next) return { kind: "unclear", detail: `it asked for a step not read (${next.slice(0, 40)})` };
    // The page sends a BAD_REQUEST with no next step to the login.
    if (code === "BAD_REQUEST") return { kind: "signed_out" };
    return { kind: "unclear", detail: `Foundit answered 400${code ? ` ${code.slice(0, 40)}` : ""}` };
  }
  if (status === 404) {
    const code = text(api?.errorCode) || text(top.apiResponse);
    if (code === "PROFILE_NOT_FOUND") return { kind: "profile_needed", action: "PROFILE_NOT_FOUND" };
    if (code === "RESOURCE_NOT_FOUND") return { kind: "closed" };
  }
  if (status === 403 || status === 429) return { kind: "refused", detail: `Foundit refused the request (${status})` };
  return { kind: "unclear", detail: `Foundit answered ${status}` };
}

/** A screening answer as Foundit's form takes it: "yes" / "no" for a radio question, up to 150 characters of text. */
export function founditAnswer(type: string, value: string): string | null {
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  if (type === "radio") return /^y(es)?\b/i.test(trimmed) ? "yes" : /^no?\b/i.test(trimmed) ? "no" : null;
  if (trimmed.length <= FOUNDIT_TEXT_MAX) return trimmed;
  const sentence = trimmed.match(/^.*?[.!?](?=\s|$)/)?.[0];
  return sentence && sentence.length <= FOUNDIT_TEXT_MAX ? sentence : `${trimmed.slice(0, FOUNDIT_TEXT_MAX - 1).replace(/\s+\S*$/, "")}…`;
}

/** One direct conversation with Foundit for one user: their sealed session, their proxy. `mock`: this app's mock services. */
export class FounditDirect {
  readonly started = Date.now();
  /** Requests sent again after no answer: a DUPLICATE_APPLY after one is this run's own apply. */
  lostAnswers = 0;

  private constructor(
    private readonly base: string,
    private readonly query: string,
    private readonly cookie: string | null,
    private readonly forwarder: Forwarder | null,
  ) {}

  /** Opens the user's session. Throws DirectUnsure ("no_session") when there is no saved Foundit sign-in. */
  static async open(userId: string, options: { mockUrl?: string } = {}): Promise<FounditDirect> {
    if (options.mockUrl) {
      const url = new URL(options.mockUrl);
      const flow = url.searchParams.get("flow") ?? "";
      return new FounditDirect(`${url.origin}${MOCK_FOUNDIT_PATH}`, flow ? `&flow=${encodeURIComponent(flow)}` : "", null, null);
    }
    const key = siteStateKey(userId, "foundit");
    const file = await storage.get(key).catch(() => null);
    const plain = file ? unseal(file.bytes, key) : null;
    if (!plain) throw new DirectUnsure("no saved Foundit sign-in opens here", "no_session");
    let cookies: Cookie[];
    try {
      const parsed = JSON.parse(Buffer.from(plain).toString("utf8")) as { cookies?: Cookie[] };
      if (!Array.isArray(parsed.cookies)) throw new Error("no cookies");
      const now = Date.now() / 1000;
      cookies = parsed.cookies.filter((cookie) => onSiteDomain(cookie.domain, "foundit") && (cookie.expires < 0 || cookie.expires > now));
    } catch {
      throw new DirectUnsure("the saved Foundit sign-in is not in the expected shape", "session_shape");
    }
    // The user's own residential proxy, as every signed-in site's request: never the worker's own address.
    const egress = egressFor(userId, "foundit");
    let forwarder: Forwarder | null = null;
    if (egress) {
      if (!egress.server.startsWith("http://")) throw new DirectUnsure("this proxy kind is only for the browser", "proxy_kind");
      const upstream = new URL(egress.server);
      forwarder = await startForwarder({ host: upstream.hostname, port: Number(upstream.port), username: egress.username, password: egress.password });
    }
    return new FounditDirect(FOUNDIT, "", cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "), forwarder);
  }

  get mock() {
    return this.cookie === null;
  }

  /** Proxy bytes so far (zero without a proxy). */
  bytes() {
    const counted = this.forwarder?.bytes() ?? { up: 0, down: 0 };
    return counted.up + counted.down;
  }

  private headers(extra: Record<string, string> = {}) {
    const base: Record<string, string> = { accept: "application/json, text/plain, */*", ...extra };
    if (this.mock) return base;
    // The saved cookies as the page sends them; a reply's cookies are not kept (Akamai's renewals belong to its browser).
    return { ...base, "user-agent": USER_AGENT, "accept-language": "en-GB,en;q=0.9", referer: `${FOUNDIT}/`, origin: FOUNDIT, cookie: this.cookie ?? "" };
  }

  private async send(path: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }): Promise<DirectReply> {
    const started = Date.now();
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await call(`${this.base}${path}`, init, this.forwarder?.port ?? null);
        if (res.status === 502 || res.status === 503 || res.status === 504) throw new Error(`its gateway answered ${res.status}`);
        let json: unknown = null;
        try {
          json = res.text ? JSON.parse(res.text) : null;
        } catch {
          /* an HTML page: Akamai's "Access Denied", a login page */
        }
        return { status: res.status, json, ms: Date.now() - started };
      } catch (error) {
        if (attempt >= RETRY_WAITS_MS.length) throw new DirectTransient(`Foundit did not answer (${error instanceof Error ? error.message.slice(0, 80) : "network"})`);
        this.lostAnswers += 1;
        await sleep(RETRY_WAITS_MS[attempt]);
      }
    }
  }

  /** Foundit's Apply press: this sends the application (a 200 is "applied"). Only after check('submit'). */
  apply(jobId: string) {
    return this.send(`${APPLY_PATH}?jobId=${encodeURIComponent(jobId)}${this.query}`, { method: "GET", headers: this.headers() });
  }

  /** The step after a 400: the screening answers, the profile to use, or the apply once more. */
  step(body: Record<string, unknown>) {
    const query = this.query ? `?${this.query.slice(1)}` : "";
    return this.send(`${STEP_PATH}${query}`, { method: "POST", headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify(body) });
  }

  /** One page of Foundit's job search as its search page reads it (`/middleware/jobsearch`, newest first): a read. */
  search(query: string, options: { start?: number; limit?: number; experience?: string } = {}) {
    const params = new URLSearchParams({ sort: "2", limit: String(options.limit ?? 100), start: String(options.start ?? 0), query });
    if (options.experience) params.set("experienceRanges", options.experience);
    return this.send(`/middleware/jobsearch?${params}`, { method: "GET", headers: this.headers() });
  }

  /** A job's details as its page reads them (`/middleware/jobdetail/<id>`): a read, nothing is sent. */
  detail(jobId: string) {
    return this.send(`/middleware/jobdetail/${encodeURIComponent(jobId)}`, { method: "GET", headers: this.headers() });
  }

  async close() {
    await this.forwarder?.close();
  }
}

/**
 * Whether Foundit takes this job's applications itself (its Apply, no company form): a job Foundit lists from its own
 * recruiters (`jobSource` ORGANIC), with quick apply and no redirect, still open. The rest go to LinkedIn or the
 * company's site (TDD 2.5: 83% of jobsinblr's Foundit jobs go to LinkedIn), which we cannot apply to here.
 */
export function founditTakesApply(json: unknown): { ok: true; questionnaire: boolean } | { ok: false; reason: string } {
  const top = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const job = (top.jobDetailResponse && typeof top.jobDetailResponse === "object" ? top.jobDetailResponse : null) as Record<string, unknown> | null;
  if (!job) return { ok: false, reason: "no_detail" };
  if (top.activeJob === false || job.status === "EXPIRED" || job.isExpired === true) return { ok: false, reason: "closed" };
  const source = String(job.jobSource ?? job.jobClassification ?? "");
  if (source && source !== "ORGANIC") return { ok: false, reason: `source_${source.toLowerCase()}` };
  if (typeof job.redirectUrl === "string" && job.redirectUrl.trim()) return { ok: false, reason: "company_site" };
  if (!job.quickApplyJob) return { ok: false, reason: "no_quick_apply" };
  return { ok: true, questionnaire: Boolean(job.questionnaire) };
}
