import { randomBytes } from "node:crypto";
import { unseal } from "@/lib/sealed";
import { storage } from "@/lib/storage";
import { onSiteDomain, siteStateKey } from "@/modules/sources";
import { openBrowser, type OpenBrowser } from "../browser";
import { csrfOf } from "./linkedin";
import { call, DirectTransient, DirectUnsure } from "./naukriDirect";

// LinkedIn's own Easy Apply requests, sent with the user's sealed LinkedIn session through the user's own residential
// proxy, with no browser (L2, docs/linkedin/TDD.md 4.3). Exactly what LinkedIn's job page sends, as read on 18 Dec and
// proven that day by one application sent this way (job 4502098808, LinkedIn's record "applied"):
//   1. the job:        GET  /voyager/api/jobs/jobPostings/<id>                 is it Easy Apply, open, already applied
//   2. the questions:  GET  /voyager/api/voyagerJobsDashOnsiteApplyApplication  labels, kinds, options, required
//   3. the form:       POST /flagship-web/rsc-action/actions/navigation         the Easy Apply screen as LinkedIn's page
//                      opens it: every answer's key and starting value, and the submit request's own template
//   4. the submit:     POST /flagship-web/rsc-action/actions/server-request     SENDS the application
// Calls 1-3 only read. No value of the page's own making is made here (the tracking ids are random, as the page's are),
// and a check is never answered. The runner decides every answer and status (runner.ts runLinkedinDirect). LinkedIn's
// older JSON submit (`?action=submitApplication`) answers 400 since the new web (18 Dec) and is not used.

const LINKEDIN = "https://www.linkedin.com";
/** The mock LinkedIn calls (app/mock/linkedin) for test profiles and tests: the same paths under this app. */
export const MOCK_LINKEDIN_PATH = "/mock/linkedin";
const EASY_APPLY_SCREEN = "com.linkedin.sdui.flagshipnav.jobs.easyapply.EasyApply";
const SUBMIT_REQUEST = "com.linkedin.sdui.requests.jobseeker.easyapply.submit";
export const LINKEDIN_JOB_PATH = "/voyager/api/jobs/jobPostings/";
export const LINKEDIN_FORM_PATH = "/voyager/api/voyagerJobsDashOnsiteApplyApplication";
export const LINKEDIN_OPEN_PATH = "/flagship-web/rsc-action/actions/navigation";
export const LINKEDIN_SUBMIT_PATH = "/flagship-web/rsc-action/actions/server-request";
export const LINKEDIN_SEARCH_PATH = "/voyager/api/voyagerJobsDashJobCards";
// Waits before a READ is sent again after no answer. The submit is never sent again here: LinkedIn has no "already
// applied" answer to a second submit that we have read, so a lost submit answer is checked by reading the job (applied).
const RETRY_WAITS_MS = [2_000, 6_000];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** India, as LinkedIn's job search names it (its geoId). */
export const LINKEDIN_INDIA = "102713980";
/** LinkedIn's single-line answers hold this many characters; longer text goes in a multi-line box. */
export const LINKEDIN_LINE_MAX = 300;

type Cookie = { name: string; value: string; domain: string; expires: number };
type Raw = { status: number; text: string; ms: number };
type Init = { method: "GET" | "POST"; headers: Record<string, string>; body?: string; referrer?: string };

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const randomId = (bytes: number) => randomBytes(bytes).toString("base64");

/** What LinkedIn's own job record says about applying to it. */
export type LinkedinJob =
  | { kind: "easy_apply"; title: string; company: string; limitReached: boolean }
  | { kind: "applied"; at: Date | null }
  | { kind: "company_site"; url: string }
  | { kind: "closed" }
  | { kind: "unclear"; detail: string };

/** Reads `jobPostings/<id>` (accept: application/json). Pure; checked by scripts/linkedin-direct-smoke.ts. */
export function readLinkedinJob(json: unknown): LinkedinJob {
  const job = record(json);
  if (!job) return { kind: "unclear", detail: "the job came back in a shape not read" };
  const applying = record(job.applyingInfo);
  if (applying?.applied === true) return { kind: "applied", at: typeof applying.appliedAt === "number" ? new Date(applying.appliedAt) : null };
  if (applying?.closed === true || (text(job.jobState) && text(job.jobState) !== "LISTED")) return { kind: "closed" };
  const method = record(job.applyMethod);
  const kind = method ? Object.keys(method)[0] ?? "" : "";
  if (/OffsiteApply$/.test(kind)) return { kind: "company_site", url: text(record(method?.[kind])?.companyApplyUrl) };
  if (!/OnsiteApply$/.test(kind)) return { kind: "unclear", detail: `its apply method is not read (${kind.split(".").pop() || "none"})` };
  const details = record(job.companyDetails);
  const company = details ? record(details[Object.keys(details)[0] ?? ""]) : null;
  const name = text(record(company?.companyResolutionResult)?.name) || text(company?.companyName);
  return { kind: "easy_apply", title: text(job.title), company: name, limitReached: job.jobApplicationLimitReached === true };
}

/** One question of an Easy Apply form, from LinkedIn's own form record (call 2). */
export type LinkedinQuestion = {
  /** The number LinkedIn's answer keys carry (`ea.q::<questionId>::...`). */
  questionId: string;
  kind: "number" | "text" | "textarea" | "choice" | "other";
  /** LinkedIn's own component name, kept for a question not read ("other"). */
  component: string;
  label: string;
  required: boolean;
  options: string[];
  /** Contact details and the resume: answered from the user's own LinkedIn account, never through resolveForm. */
  standard: boolean;
};

/** Reads the Easy Apply form record (call 2): its questions, in the form's order. Pure. */
export function readLinkedinQuestions(json: unknown): LinkedinQuestion[] {
  const included = list(record(json)?.included).map(record).filter((entry): entry is Record<string, unknown> => entry !== null);
  const out: LinkedinQuestion[] = [];
  for (const element of included) {
    if (!/FormElement$/.test(text(element.$type))) continue;
    const urn = text(element.urn) || text(element.entityUrn);
    const match = urn.match(/easyApplyFormElement:\(\d+,(\d+),([^)]*)\)/);
    if (!match) continue;
    const [, questionId, tail] = match;
    const components = record(element.formComponent) ?? {};
    const component = Object.keys(components)[0] ?? "";
    const body = record(components[component]) ?? {};
    const label = text(record(element.title)?.text).trim();
    const options = [...list(body.textSelectableOptions), ...list(body.selectableOptions)]
      .map((option) => text(record(record(option)?.optionText)?.text) || text(record(record(record(option)?.textSelectableOption)?.optionText)?.text))
      .filter(Boolean);
    const standard = /^(phoneNumber|email|document)/i.test(tail) || /^(email address|phone country code|mobile phone number)$/i.test(label);
    const numeric = /"(?:integer|decimal|numeric)[A-Za-z]*"/i.test(JSON.stringify(body.validationMetadata ?? {})) || tail === "numeric";
    const kind: LinkedinQuestion["kind"] =
      component === "singleLineTextFormComponent" ? (numeric ? "number" : "text")
      : component === "multiLineTextFormComponent" ? "textarea"
      : component === "radioButtonFormComponent" || component === "textEntityListFormComponent" ? (options.length > 0 ? "choice" : "other")
      : "other";
    out.push({ questionId, kind, component, label, required: element.required === true, options, standard });
  }
  return out;
}

/** The Easy Apply screen as LinkedIn's page opens it (call 3): the submit request's template and every starting value. */
export type LinkedinForm = {
  template: Record<string, unknown>;
  /** The keys the submit sends, in its own order (the template's requested state keys). */
  keys: string[];
  /** Each key's starting value: LinkedIn's own fill (the account's contact details, its chosen resume, saved answers). */
  start: Map<string, { kind: "stringValue" | "booleanValue"; value: string | boolean }>;
  /** The key of "Follow <company>" (ticked on LinkedIn's page; always sent unticked here). */
  followKey: string | null;
  /** Keys the template sends as lists or dates, which are not read yet. */
  unread: string[];
};

/** The JSON object (as text) that starts at `start` (a `{`), or null. */
function objectAt(source: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const c = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

/** Reads the Easy Apply screen (call 3, LinkedIn's streamed page data, about 0.5 MB). Pure; null when its shape is not read. */
export function readLinkedinForm(stream: string): LinkedinForm | null {
  const marker = stream.indexOf(`"requestId":"${SUBMIT_REQUEST}"`);
  if (marker < 0) return null;
  let template: Record<string, unknown> | null = null;
  try {
    template = record(JSON.parse(objectAt(stream, stream.lastIndexOf("{", marker)) ?? "null"));
  } catch {
    return null;
  }
  const args = record(template?.requestedArguments);
  const payload = record(args?.payload);
  if (!template || !args || !payload) return null;
  const keys = list(args.requestedStateKeys).map((entry) => text(record(record(record(entry)?.key)?.value)?.id)).filter(Boolean);
  if (keys.length === 0) return null;
  const start: LinkedinForm["start"] = new Map();
  for (const key of keys) {
    const prefix = `{"key":{"key":{"value":{"$case":"id","id":${JSON.stringify(key)}}}},"value":`;
    const at = stream.indexOf(prefix);
    if (at < 0) continue;
    try {
      const value = record(JSON.parse(objectAt(stream, at + prefix.length) ?? "null"));
      const kind = text(value?.$case);
      if (kind === "stringValue" && typeof value?.stringValue === "string") start.set(key, { kind, value: value.stringValue });
      else if (kind === "booleanValue" && typeof value?.booleanValue === "boolean") start.set(key, { kind, value: value.booleanValue });
    } catch {
      /* a value not read stays unset */
    }
  }
  const followKey = text(record(payload.followCompany)?.key) || null;
  const unread = [...list(payload.questionListFieldsList), ...list(payload.questionDateFieldsList)].map((entry) => text(record(entry)?.key)).filter(Boolean);
  return { template, keys, start, followKey, unread };
}

/** The question a key answers (`ea.q::<questionId>::...`), or null for keys that are not a question's (the follow box). */
export function questionIdOfKey(key: string): string | null {
  return key.match(/^ea\.q::(\d+)::/)?.[1] ?? null;
}

/**
 * The submit request's body (call 4), as LinkedIn's page builds it from the form: the template, and every requested key
 * with its value (`answers` over the starting values), "Follow <company>" always unticked. Pure.
 */
export function linkedinSubmitBody(form: LinkedinForm, answers: Map<string, string>): Record<string, unknown> {
  const states = form.keys.map((key) => {
    const follow = key === form.followKey;
    const startValue = form.start.get(key);
    const value: string | boolean = follow ? false : answers.has(key) ? (answers.get(key) as string) : startValue?.value ?? "";
    return {
      key,
      namespace: "MemoryNamespace",
      value,
      originalProtoCase: typeof value === "boolean" ? "booleanValue" : "stringValue",
      protoKey: { $type: "proto.sdui.Key", value: { $case: "id", id: key } },
    };
  });
  const args = record(form.template.requestedArguments) ?? {};
  return {
    requestId: form.template.requestId,
    serverRequest: form.template,
    states,
    requestedArguments: { ...args, screenId: EASY_APPLY_SCREEN, states, knownTemplateIds: [] },
  };
}

/** What LinkedIn's submit reply says (call 4). */
export type LinkedinSubmitRead =
  | { kind: "sent"; evidence: string }
  | { kind: "form_errors"; detail: string }
  | { kind: "signed_out" }
  | { kind: "refused"; detail: string }
  | { kind: "unclear"; detail: string };

/** Reads the submit reply: sent when LinkedIn's own response lists no errors and sets the job's apply state to "Applied". Pure. */
export function readLinkedinSubmit(status: number, stream: string, jobId: string): LinkedinSubmitRead {
  if (status === 401) return { kind: "signed_out" };
  if (status === 403 || status === 429 || status === 999) return { kind: "refused", detail: `LinkedIn refused the request (${status})` };
  if (status !== 200) return { kind: "unclear", detail: `LinkedIn answered ${status}` };
  const errorsAt = stream.indexOf('"errors":[');
  if (errorsAt >= 0 && stream[errorsAt + '"errors":['.length] !== "]") {
    const words = [...stream.slice(errorsAt, errorsAt + 2000).matchAll(/"(?:text|message)":"([^"]{3,160})"/g)].map((m) => m[1]).slice(0, 2);
    return { kind: "form_errors", detail: words.join("; ") || "LinkedIn listed errors in its reply" };
  }
  if (/ToastPresetCategory_ERROR/.test(stream)) return { kind: "form_errors", detail: "LinkedIn showed its error notice (We couldn't submit your application)" };
  const applied = new RegExp(`"id":"jdpApplyState_${jobId}"\\}\\}\\},"value":\\{"\\$case":"stringValue","stringValue":"Applied"`).test(stream);
  if (applied) return { kind: "sent", evidence: "LinkedIn's submit answered with no errors and the job's state Applied" };
  if (errorsAt >= 0) return { kind: "unclear", detail: "LinkedIn's reply listed no errors but did not mark the job applied" };
  return { kind: "unclear", detail: "LinkedIn's reply was in a shape not read" };
}

/**
 * An answer as LinkedIn's form takes it: a number for a number box (its integer, or one decimal), the exact option for a
 * choice, the text cut at a sentence end for a line. Null when the value does not fit the question.
 */
export function linkedinAnswer(question: Pick<LinkedinQuestion, "kind" | "options">, value: string): string | null {
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  if (question.kind === "number") {
    const found = trimmed.match(/\d+(?:\.\d+)?/)?.[0];
    if (!found) return null;
    const n = Number(found);
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
  }
  if (question.kind === "choice") {
    const exact = question.options.find((option) => option.toLowerCase() === trimmed.toLowerCase());
    if (exact) return exact;
    const lead = trimmed.match(/^(yes|no)\b/i)?.[1]?.toLowerCase();
    return lead ? (question.options.find((option) => option.toLowerCase() === lead) ?? null) : null;
  }
  if (question.kind === "textarea" || trimmed.length <= LINKEDIN_LINE_MAX) return trimmed;
  const sentence = trimmed.match(/^.*?[.!?](?=\s|$)/)?.[0];
  return sentence && sentence.length <= LINKEDIN_LINE_MAX ? sentence : `${trimmed.slice(0, LINKEDIN_LINE_MAX - 1).replace(/\s+\S*$/, "")}…`;
}

/** One card of an Easy Apply search (search reads only). */
export type LinkedinCard = { jobId: string; title: string; company: string; location: string };

/** Reads one page of `voyagerJobsDashJobCards` (normalized JSON): its job cards and LinkedIn's total. Pure. */
export function readLinkedinSearch(json: unknown): { cards: LinkedinCard[]; total: number } {
  const top = record(json);
  const total = Number(record(record(top?.data)?.paging)?.total) || 0;
  const seen = new Set<string>();
  const cards: LinkedinCard[] = [];
  for (const entry of list(top?.included).map(record)) {
    if (!entry || !/JobPostingCard$/.test(text(entry.$type))) continue;
    const jobId = (text(entry.jobPostingUrn) || text(entry.entityUrn)).match(/(\d{6,})/)?.[1];
    const title = text(entry.jobPostingTitle) || text(record(entry.title)?.text);
    if (!jobId || !title || seen.has(jobId)) continue;
    seen.add(jobId);
    cards.push({ jobId, title, company: text(record(entry.primaryDescription)?.text), location: text(record(entry.secondaryDescription)?.text) });
  }
  return { cards, total };
}

/**
 * One direct conversation with LinkedIn for one user: our own requests, sent from the user's signed-in Chrome through
 * their proxy. LinkedIn turns away a script's own client from a proxy address (18 Dec: Node through IPRoyal got 404 for
 * every path, robots.txt too, and 429 for a job page, while Chrome through the same address was served), so each call
 * is the page's own fetch, from LinkedIn's robots.txt (no feed, no pictures). `mock`: this app's mock calls, from Node.
 */
export class LinkedinDirect {
  readonly started = Date.now();
  private counted = 0;
  private signedIn = false;

  private constructor(
    private readonly base: string,
    private readonly query: string,
    private readonly csrf: string,
    private readonly session: OpenBrowser | null,
  ) {}

  /** Opens the user's session. Throws DirectUnsure ("no_session") when there is no saved LinkedIn sign-in. */
  static async open(userId: string, options: { mockUrl?: string } = {}): Promise<LinkedinDirect> {
    if (options.mockUrl) {
      const url = new URL(options.mockUrl);
      const flow = url.searchParams.get("flow") ?? "";
      return new LinkedinDirect(`${url.origin}${MOCK_LINKEDIN_PATH}`, flow ? `flow=${encodeURIComponent(flow)}` : "", "mock", null);
    }
    const key = siteStateKey(userId, "linkedin");
    const file = await storage.get(key).catch(() => null);
    const plain = file ? unseal(file.bytes, key) : null;
    if (!plain) throw new DirectUnsure("no saved LinkedIn sign-in opens here", "no_session");
    let cookies: Cookie[];
    try {
      const parsed = JSON.parse(Buffer.from(plain).toString("utf8")) as { cookies?: Cookie[] };
      if (!Array.isArray(parsed.cookies)) throw new Error("no cookies");
      const now = Date.now() / 1000;
      cookies = parsed.cookies.filter((cookie) => onSiteDomain(cookie.domain, "linkedin") && (cookie.expires < 0 || cookie.expires > now));
    } catch {
      throw new DirectUnsure("the saved LinkedIn sign-in is not in the expected shape", "session_shape");
    }
    const csrf = csrfOf(cookies);
    if (!csrf || !cookies.some((cookie) => cookie.name === "li_at")) throw new DirectUnsure("the saved LinkedIn sign-in has no session", "no_session");
    // The user's signed-in Chrome, through their own residential proxy (openBrowser refuses without one): never the
    // worker's own address. Not saved on close unless LinkedIn still answered as signed in (close below).
    const session = await openBrowser(`${LINKEDIN}/robots.txt`, userId, { site: "linkedin", persist: false });
    if (!session.page.url().startsWith(`${LINKEDIN}/`)) {
      await session.close();
      throw new DirectTransient("LinkedIn's page did not open in the window");
    }
    return new LinkedinDirect(LINKEDIN, "", csrf, session);
  }

  get mock() {
    return this.session === null;
  }

  /** The calls' own bytes so far (bodies sent and answers read); the window's whole proxy traffic is kept on close. */
  bytes() {
    return this.counted;
  }

  private url(path: string) {
    if (!this.query) return `${this.base}${path}`;
    return `${this.base}${path}${path.includes("?") ? "&" : "?"}${this.query}`;
  }

  // The headers LinkedIn's own page adds; Chrome adds its cookies, user agent, origin and the rest itself.
  private headers(kind: "json" | "normalized" | "action") {
    const accept = kind === "json" ? "application/json" : kind === "normalized" ? "application/vnd.linkedin.normalized+json+2.1" : "*/*";
    const base: Record<string, string> = { accept, "csrf-token": this.csrf };
    if (kind !== "action") base["x-restli-protocol-version"] = "2.0.0";
    if (kind === "action") base["content-type"] = "application/json";
    if (!this.mock) base["x-li-lang"] = "en_US";
    return base;
  }

  private referrer(jobId: string | null) {
    return jobId ? `${LINKEDIN}/jobs/view/${jobId}/` : `${LINKEDIN}/jobs/`;
  }

  /** One call: the window's own fetch (a mock: from Node, to this app). Throws when there is no answer. */
  private async send(path: string, init: Init): Promise<{ status: number; text: string }> {
    const url = this.url(path);
    const res = this.session
      ? await this.session.page.evaluate(
          async ({ url, init }) => {
            const answer = await fetch(url, { method: init.method, headers: init.headers, body: init.body, referrer: init.referrer, credentials: "include" });
            return { status: answer.status, text: await answer.text() };
          },
          { url, init },
        )
      : await call(url, { method: init.method, headers: init.headers, body: init.body }, null);
    this.counted += (init.body?.length ?? 0) + res.text.length;
    if (res.status === 200) this.signedIn = true;
    return res;
  }

  /** A read: sent again after no answer (a read changes nothing). */
  private async read(path: string, init: Init): Promise<Raw> {
    const started = Date.now();
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await this.send(path, init);
        if (res.status === 502 || res.status === 503 || res.status === 504) throw new Error(`its gateway answered ${res.status}`);
        return { status: res.status, text: res.text, ms: Date.now() - started };
      } catch (error) {
        if (attempt >= RETRY_WAITS_MS.length) throw new DirectTransient(`LinkedIn did not answer (${error instanceof Error ? error.message.slice(0, 80) : "network"})`);
        await sleep(RETRY_WAITS_MS[attempt]);
      }
    }
  }

  private static json(raw: Raw): unknown {
    try {
      return raw.text ? JSON.parse(raw.text) : null;
    } catch {
      return null;
    }
  }

  /** Call 1: the job's own record (a read). */
  async job(jobId: string) {
    const raw = await this.read(`${LINKEDIN_JOB_PATH}${encodeURIComponent(jobId)}?decorationId=com.linkedin.voyager.deco.jobs.web.shared.WebFullJobPosting-65`, { method: "GET", headers: this.headers("json"), referrer: this.referrer(jobId) });
    return { status: raw.status, json: LinkedinDirect.json(raw) };
  }

  /** Call 2: the Easy Apply form's questions (a read). */
  async questions(jobId: string) {
    const urn = encodeURIComponent(`urn:li:fsd_jobPosting:${jobId}`);
    const raw = await this.read(`${LINKEDIN_FORM_PATH}?decorationId=com.linkedin.voyager.dash.deco.jobs.OnsiteApplyApplication-67&jobPostingUrn=${urn}&q=jobPosting`, { method: "GET", headers: this.headers("normalized"), referrer: this.referrer(jobId) });
    return { status: raw.status, json: LinkedinDirect.json(raw) };
  }

  /** Call 3: the Easy Apply screen as LinkedIn's page opens it (a read: opening the form sends nothing). */
  async form(jobId: string, company: string) {
    const body = {
      clientArguments: {
        $type: "proto.sdui.actions.requests.RequestedArguments",
        requestedStateKeys: [],
        payload: { jobId, companyName: company, trackingId: randomId(16), applicantTrackingSystemName: "LinkedIn" },
        requestMetadata: { $type: "proto.sdui.common.RequestMetadata" },
        states: [],
        screenId: EASY_APPLY_SCREEN,
        knownTemplateIds: [],
      },
      isModal: true,
    };
    const raw = await this.read(`${LINKEDIN_OPEN_PATH}?screenId=${EASY_APPLY_SCREEN}&sduiid=${EASY_APPLY_SCREEN}`, { method: "POST", headers: this.headers("action"), body: JSON.stringify(body), referrer: this.referrer(jobId) });
    return { status: raw.status, text: raw.text };
  }

  /** Call 4: the submit. This SENDS the application. Only after check('submit'); never sent twice by this class. */
  async submit(jobId: string, body: Record<string, unknown>) {
    const started = Date.now();
    try {
      const res = await this.send(`${LINKEDIN_SUBMIT_PATH}?sduiid=${SUBMIT_REQUEST}&parentSpanId=${encodeURIComponent(randomId(8))}`, { method: "POST", headers: this.headers("action"), body: JSON.stringify(body), referrer: this.referrer(jobId) });
      return { status: res.status, text: res.text, ms: Date.now() - started };
    } catch (error) {
      // No answer: it may have gone through. The runner reads the job (applied or not) before anything else.
      throw new DirectUnsure(`LinkedIn did not answer the submit (${error instanceof Error ? error.message.slice(0, 80) : "network"})`, "submit_lost");
    }
  }

  /** One page of the user's Easy Apply search, newest first (a read). `days`: posted within; `experience`: LinkedIn's levels 1-6. */
  async search(keywords: string, options: { start?: number; count?: number; days?: number; experience?: number[]; geoId?: string } = {}) {
    const filters = [
      "applyWithLinkedin:List(true)",
      `timePostedRange:List(r${(options.days ?? 7) * 86_400})`,
      ...(options.experience?.length ? [`experience:List(${options.experience.join(",")})`] : []),
      "sortBy:List(DD)",
    ].join(",");
    const query = `(origin:JOB_SEARCH_PAGE_JOB_FILTER,keywords:${encodeURIComponent(keywords)},locationUnion:(geoId:${options.geoId ?? LINKEDIN_INDIA}),selectedFilters:(${filters}),spellCorrectionEnabled:true)`;
    const raw = await this.read(
      `${LINKEDIN_SEARCH_PATH}?decorationId=com.linkedin.voyager.dash.deco.jobs.search.JobSearchCardsCollection-220&count=${options.count ?? 25}&q=jobSearch&query=${query}&start=${options.start ?? 0}`,
      { method: "GET", headers: this.headers("normalized"), referrer: this.referrer(null) },
    );
    return { status: raw.status, json: LinkedinDirect.json(raw) };
  }

  /** Closes the window. LinkedIn's renewed cookies are kept only when it answered as signed in: a window it signed out never replaces a good sign-in. */
  async close() {
    if (!this.session) return;
    try {
      if (this.signedIn) await this.session.saveState();
    } finally {
      await this.session.close();
    }
  }
}
