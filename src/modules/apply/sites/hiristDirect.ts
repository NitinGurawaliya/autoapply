import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { seal, unseal } from "@/lib/sealed";
import { storage } from "@/lib/storage";
import { egressFor, onSiteDomain, siteStateKey } from "@/modules/sources";
import { recordProxyWindow } from "../browser";
import { startForwarder, type Forwarder } from "../proxy-forwarder";
import { shapeOf } from "./naukriChat";
import { call, DirectUnsure, type DirectReply } from "./naukriDirect";

// Hirist's own apply and screening requests, sent with the user's sealed Hirist session through the user's own
// residential proxy, with no browser (docs/hirist/TDD.md 13.2 V2, 13.4 design; HIRIST_DIRECT_APPLY=1, off by default).
// Sends exactly what Hirist's page sends (its job API client, `_app` module 67015/75944, and its screening widget, chunk
// 2958; read 14 Dec): cookies only, no value of the page's own making, never a check answered. Never `check_apply`
// (the desktop page does not send it; 13.2 "Which calls only read"). The runner decides every answer and status
// (runner.ts runHiristDirect); anything this file is not sure of is "unsure", and the run goes to the browser.

const HIRIST = "https://www.hirist.com";
const API = "https://gladiator.hirist.com";
const ASSESS = "https://assessmentapi.hirist.com/v1";
const API_HOST = new URL(API).hostname;
// The mock Hirist services (app/mock/hirist) for test profiles and tests: both APIs under this app.
const MOCK_HIRIST_PATH = "/mock/hirist";
// The stealthy Chrome's kind of browser (Chrome on the worker's own system), as Hirist's page would send it.
const USER_AGENT = process.env.HIRIST_DIRECT_UA?.trim() || process.env.NAUKRI_DIRECT_UA?.trim() || "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
// Waits before an apply is sent again after no answer (as Naukri's direct path).
const RETRY_WAITS_MS = [2_000, 6_000];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Hirist or the proxy did not answer (no reply, or a gateway's 502–504): the request may be sent again. */
export class HiristTransient extends DirectUnsure {
  constructor(message: string) {
    super(message, "hirist_down");
  }
}
/** Hirist showed a check (its 403 FORBIDDEN, a page where JSON was due) or turned us away (429): the run stops, never answered. */
export class HiristCheck extends Error {
  constructor(
    message: string,
    readonly stop: "challenge" | "refused",
  ) {
    super(message);
  }
}

export function hiristDirectOn(env: Record<string, string | undefined> = process.env) {
  return env.HIRIST_DIRECT_APPLY?.trim() === "1";
}

type Cookie = { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: "Strict" | "Lax" | "None" };
type Jar = { cookies: Cookie[]; origins: unknown[] };

const live = (cookie: Cookie, now: number) => cookie.expires < 0 || cookie.expires > now;
/** Whether a browser sends this cookie to `host`: a domain cookie (".hirist.com") to the domain and its hosts, a host-only one to its host. */
export function sentTo(cookie: { domain: string }, host: string) {
  const domain = cookie.domain.toLowerCase();
  const target = host.toLowerCase();
  if (domain.startsWith(".")) return target === domain.slice(1) || target.endsWith(domain);
  return target === domain;
}

/** The cookies a request to `host` carries now. */
export function cookieHeaderFor(jar: Cookie[], host: string, now = Date.now() / 1000) {
  return jar
    .filter((cookie) => live(cookie, now) && sentTo(cookie, host))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

/** Names a request to `host` would carry twice (none, after mergeSetCookiesFor). */
export function doubledNamesFor(jar: Cookie[], host: string, now = Date.now() / 1000) {
  const names = jar.filter((cookie) => live(cookie, now) && sentTo(cookie, host)).map((cookie) => cookie.name);
  return [...new Set(names.filter((name, at) => names.indexOf(name) !== at))];
}

/**
 * Set-Cookie lines from a reply of `host` applied to a Playwright-style jar, as Naukri's direct path does it
 * (docs/naukri/TDD.md 13.20, the sign-out): a renewed cookie replaces every cookie of its name that a request to the host
 * carried, keeping the first one's domain, path and flags (the browser's own), so there is one of each; an expired one
 * is dropped. Returns the names it changed. Pure.
 */
export function mergeSetCookiesFor(jar: Cookie[], lines: string[], host: string, now = Date.now() / 1000): string[] {
  const changed: string[] = [];
  for (const line of lines) {
    const [pair, ...attributes] = line.split(";").map((part) => part.trim());
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const cookie: Cookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1), domain: host, path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" };
    let maxAge: number | null = null;
    for (const attribute of attributes) {
      const at = attribute.indexOf("=");
      const key = (at < 0 ? attribute : attribute.slice(0, at)).toLowerCase();
      const value = at < 0 ? "" : attribute.slice(at + 1);
      if (key === "domain" && value) cookie.domain = value.startsWith(".") ? value : `.${value}`;
      else if (key === "path") cookie.path = value || "/";
      else if (key === "expires") {
        const time = Date.parse(value);
        if (!Number.isNaN(time)) cookie.expires = time / 1000;
      } else if (key === "max-age") maxAge = Number(value);
      else if (key === "httponly") cookie.httpOnly = true;
      else if (key === "secure") cookie.secure = true;
      else if (key === "samesite") cookie.sameSite = /^strict$/i.test(value) ? "Strict" : /^none$/i.test(value) ? "None" : "Lax";
    }
    if (maxAge !== null && !Number.isNaN(maxAge)) cookie.expires = now + maxAge;
    if (!onSiteDomain(cookie.domain, "hirist")) continue;
    changed.push(cookie.name);
    const same = (c: Cookie) => c.name === cookie.name && (sentTo(c, host) ? sentTo(cookie, host) : c.domain === cookie.domain && c.path === cookie.path);
    const index = jar.findIndex(same);
    const keep = index >= 0 ? jar[index] : null;
    for (let at = jar.length - 1; at >= 0; at -= 1) if (same(jar[at])) jar.splice(at, 1);
    if (cookie.expires >= 0 && cookie.expires <= now) continue;
    const renewed = keep ? { ...keep, value: cookie.value, expires: cookie.expires } : cookie;
    jar.splice(index >= 0 ? index : jar.length, 0, renewed);
  }
  return changed;
}

type Sent = DirectReply & { text: string; changed: string[] };
type Init = { method: "GET" | "POST"; headers: Record<string, string>; body?: string };

/**
 * What a reply looked like, for an event: its status, Hirist's own error name when it gave one (JOB_ALREADY_APPLIED and
 * the like: a code, never the user's data), and the key names, never a value.
 */
export function hiristShape(reply: { status: number; json: unknown }) {
  const name = (reply.json as { error?: { name?: unknown } } | null)?.error?.name;
  const code = typeof name === "string" && /^[A-Z][A-Z0-9_]{1,60}$/.test(name) ? `${name} ` : "";
  return `${reply.status} ${code}${shapeOf(reply.json).slice(0, 160)}`;
}

const errorOf = (json: unknown) => {
  const error = (json as { error?: { name?: unknown; code?: unknown; message?: unknown } } | null)?.error;
  return { name: typeof error?.name === "string" ? error.name : "", code: typeof error?.code === "string" ? error.code : "", message: typeof error?.message === "string" ? error.message.replace(/\d{4,}/g, "<n>").slice(0, 120) : "" };
};

export type ApplyRead = { kind: "sent"; evidence: string } | { kind: "already_applied" } | { kind: "refused"; detail: string } | { kind: "unclear"; detail: string };

/** Hirist's answer to `POST /job/apply` (chunk 19921 `J`): 2xx sent; `JOB_ALREADY_APPLIED`; a refusal with its words. */
export function readHiristApply(status: number, json: unknown): ApplyRead {
  const error = errorOf(json);
  if (error.name === "JOB_ALREADY_APPLIED") return { kind: "already_applied" };
  if (status >= 200 && status < 300 && !error.name) {
    const message = typeof (json as { message?: unknown } | null)?.message === "string" ? (json as { message: string }).message.slice(0, 80) : "";
    return { kind: "sent", evidence: `Hirist's apply service answered ${status}${message ? ` "${message}"` : ""}` };
  }
  if (status >= 400 && status < 500 && (error.name || error.message)) return { kind: "refused", detail: `Hirist refused the apply (${status} ${error.name || "error"}${error.message ? `: ${error.message}` : ""})` };
  return { kind: "unclear", detail: `Hirist answered ${hiristShape({ status, json })}` };
}

/**
 * One direct conversation with Hirist for one user: their sealed session, their proxy. `mock`: this app's own mock
 * services (test profiles, tests), with no session, no proxy and no cookies.
 */
export class HiristDirect {
  readonly started = Date.now();
  private renewed = false;
  private token = "";
  /** How many times this run sent the apply (more than once only after no answer). */
  applySends = 0;
  seekerId: string | number = "";
  // The mock tells one run's calls apart by this (no cookies there).
  private readonly run = randomUUID();

  private constructor(
    private readonly userId: string,
    private readonly mockBase: string | null,
    private readonly flow: string,
    private readonly jar: Jar | null,
    private readonly forwarder: Forwarder | null,
    /** The sign-in cookies as read, so a save never overwrites a session the browser wrote meanwhile. */
    private readonly readValues: Map<string, string> = new Map(),
  ) {}

  /** Opens the user's session (null jar: nothing saved, the browser's sign-in path handles it). Throws DirectUnsure. */
  static async open(userId: string, options: { mockUrl?: string } = {}): Promise<HiristDirect> {
    if (options.mockUrl) {
      const url = new URL(options.mockUrl);
      return new HiristDirect(userId, `${url.origin}${MOCK_HIRIST_PATH}`, url.searchParams.get("flow") ?? "", null, null);
    }
    const key = siteStateKey(userId, "hirist");
    const file = await storage.get(key).catch(() => null);
    const plain = file ? unseal(file.bytes, key) : null;
    if (!plain) throw new DirectUnsure("no saved Hirist sign-in opens here", "no_session");
    let jar: Jar;
    try {
      const parsed = JSON.parse(Buffer.from(plain).toString("utf8")) as Partial<Jar>;
      if (!Array.isArray(parsed.cookies)) throw new Error("no cookies");
      jar = { cookies: parsed.cookies.filter((cookie) => onSiteDomain(cookie.domain, "hirist")), origins: Array.isArray(parsed.origins) ? parsed.origins : [] };
    } catch {
      throw new DirectUnsure("the saved Hirist sign-in is not in the expected shape", "session_shape");
    }
    if (!jar.cookies.some((cookie) => sentTo(cookie, API_HOST))) throw new DirectUnsure("the saved Hirist sign-in has no cookie for hirist.com (saved before the move?)", "no_session");
    // The user's own residential proxy, as every Hirist window (browser.ts openBrowser): never the worker's address.
    const egress = egressFor(userId, "hirist");
    let forwarder: Forwarder | null = null;
    if (egress) {
      if (!egress.server.startsWith("http://")) throw new DirectUnsure("this proxy kind is only for the browser", "proxy_kind");
      const upstream = new URL(egress.server);
      forwarder = await startForwarder({ host: upstream.hostname, port: Number(upstream.port), username: egress.username, password: egress.password });
    }
    const read = new Map(jar.cookies.filter((cookie) => sentTo(cookie, API_HOST)).map((cookie) => [cookie.name, cookie.value]));
    return new HiristDirect(userId, null, "", jar, forwarder, read);
  }

  get mock() {
    return this.jar === null;
  }

  /** Proxy bytes so far (zero without a proxy). */
  bytes() {
    const counted = this.forwarder?.bytes() ?? { up: 0, down: 0 };
    return counted.up + counted.down;
  }

  private url(service: "api" | "assess", path: string, params: Record<string, string> = {}) {
    const base = this.mockBase ? `${this.mockBase}/${service === "api" ? "gladiator" : "assessment/v1"}` : service === "api" ? API : ASSESS;
    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (this.mockBase && this.flow) url.searchParams.set("flow", this.flow);
    return url.toString();
  }

  private headers(url: string, extra: Record<string, string> = {}) {
    const base: Record<string, string> = { accept: "application/json, text/plain, */*", ...extra };
    if (this.mock) return { ...base, "x-mock-run": this.run };
    return { ...base, "user-agent": USER_AGENT, "accept-language": "en-GB,en;q=0.9", origin: HIRIST, referer: `${HIRIST}/`, cookie: cookieHeaderFor(this.jar!.cookies, new URL(url).hostname) };
  }

  private async send(url: string, init: Init): Promise<Sent> {
    const started = Date.now();
    let res: Awaited<ReturnType<typeof call>>;
    try {
      res = await call(url, init, this.forwarder?.port ?? null);
    } catch (error) {
      throw new HiristTransient(`Hirist did not answer (${error instanceof Error ? error.message.slice(0, 80) : "network"})`);
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) throw new HiristTransient(`Hirist did not answer (its gateway answered ${res.status})`);
    let json: unknown = null;
    try {
      json = res.text ? JSON.parse(res.text) : null;
    } catch {
      /* an HTML page: a check, a sign-in page */
    }
    const lines = [res.headers["set-cookie"] ?? []].flat().map(String);
    // This run's later requests carry them; only a verified renewal is written back (renew).
    const changed = this.jar && lines.length > 0 ? mergeSetCookiesFor(this.jar.cookies, lines, new URL(url).hostname) : [];
    const reply = { status: res.status, json, ms: Date.now() - started, text: res.text, changed };
    // A check or a refusal from any call stops the run (never answered); a page where JSON was due is one.
    if (res.status === 429) throw new HiristCheck("Hirist asked us to slow down (429)", "refused");
    if ((res.status === 403 && (errorOf(json).code === "FORBIDDEN" || json === null)) || (json === null && /<html|captcha/i.test(res.text.slice(0, 2000)))) throw new HiristCheck(`Hirist asked for a check (${res.status})`, "challenge");
    if (res.status === 401 || res.status === 418) throw new DirectUnsure(`Hirist says this session is signed out (${res.status})`, "signed_out");
    return reply;
  }

  /**
   * A call to Hirist's job API as its client makes it: a 406 renews the sign-in with Hirist's own refresh and sends it
   * once more; with `again`, no answer sends it again after a wait, twice at most.
   */
  private async api(method: "GET" | "POST", path: string, params: Record<string, string>, body: unknown, again: boolean): Promise<Sent> {
    let renewed = false;
    for (let wait = 0; ; ) {
      const url = this.url("api", path, params);
      let reply: Sent;
      if (path === "/job/apply") this.applySends += 1;
      try {
        reply = await this.send(url, { method, headers: this.headers(url, body === undefined ? {} : { "content-type": "application/json" }), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      } catch (error) {
        if (!(error instanceof HiristTransient) || !again || wait >= RETRY_WAITS_MS.length) throw error;
        await sleep(RETRY_WAITS_MS[wait]);
        wait += 1;
        continue;
      }
      if (reply.status === 406 && !renewed) {
        renewed = true;
        await this.renew();
        continue;
      }
      return reply;
    }
  }

  /** Hirist's own session check (`GET /auth/validate`, cookies): the user's id and the token the screening sign-in needs. */
  async signIn() {
    let reply = await this.validate();
    if (reply.status === 406) {
      await this.renew();
      reply = await this.validate();
    }
    this.take(reply);
  }

  private async validate() {
    const url = this.url("api", "/auth/validate");
    return this.send(url, { method: "GET", headers: this.headers(url, { "cache-control": "no-cache" }) });
  }

  private take(reply: Sent) {
    const body = reply.json as { token?: unknown; seekerId?: unknown } | null;
    if (reply.status !== 200 || typeof body?.token !== "string" || !body.token || (typeof body.seekerId !== "string" && typeof body.seekerId !== "number")) {
      throw new DirectUnsure(`Hirist's session check answered ${hiristShape(reply)}`, reply.status === 200 ? "session_shape" : "signed_out");
    }
    this.token = body.token;
    this.seekerId = body.seekerId;
  }

  /**
   * The page's own renewal (`GET /auth/refresh` on a 406), then checked: the jar must hold each cookie once, as the
   * browser sends it, and Hirist's session check must say signed in with it. Only then are the renewed cookies written
   * over the saved session's own. Any doubt: DirectUnsure, nothing written, and the browser applies.
   */
  private async renew() {
    if (this.mock) {
      const url = this.url("api", "/auth/refresh");
      const reply = await this.send(url, { method: "GET", headers: this.headers(url) });
      if (reply.status !== 200) throw new DirectUnsure(`Hirist's own refresh answered ${reply.status}`, "renew_refused");
      this.renewed = true;
      return;
    }
    const changed = new Set<string>();
    const url = this.url("api", "/auth/refresh");
    const reply = await this.send(url, { method: "GET", headers: this.headers(url) });
    reply.changed.forEach((name) => changed.add(name));
    if (reply.status !== 200) throw new DirectUnsure(`Hirist's own refresh did not renew the sign-in (${reply.status})`, "renew_refused");
    const doubled = doubledNamesFor(this.jar!.cookies, API_HOST);
    if (doubled.length > 0) throw new DirectUnsure(`the renewed sign-in holds ${doubled.length} cookie(s) twice`, "renew_doubled");
    const check = await this.validate();
    check.changed.forEach((name) => changed.add(name));
    if (check.status !== 200) throw new DirectUnsure(`Hirist did not take the renewed sign-in (${check.status})`, "renew_not_taken");
    this.take(check);
    this.renewed = true;
    await this.saveRenewed([...changed]);
  }

  /** The renewed cookies written over the saved session's own, read again now; nothing else in it changes. */
  private async saveRenewed(names: string[]) {
    if (names.length === 0) return;
    const connection = await db.siteConnection.findUnique({ where: { userId_site: { userId: this.userId, site: "hirist" } }, select: { status: true } });
    if (!connection || connection.status === "disconnected") return;
    const key = siteStateKey(this.userId, "hirist");
    const file = await storage.get(key);
    const plain = file ? unseal(file.bytes, key) : null;
    if (!plain) throw new DirectUnsure("the saved sign-in could not be read again to keep the renewal", "renew_save");
    const state = JSON.parse(Buffer.from(plain).toString("utf8")) as Jar;
    // The browser wrote the session since this run read it: its cookies are newer than this run's, so leave them.
    const now = state.cookies.filter((cookie) => sentTo(cookie, API_HOST));
    if ([...this.readValues].some(([name, value]) => (now.find((cookie) => cookie.name === name)?.value ?? null) !== value)) return;
    for (const name of names) {
      const fresh = this.jar!.cookies.find((cookie) => cookie.name === name && sentTo(cookie, API_HOST));
      const index = state.cookies.findIndex((cookie) => cookie.name === name && sentTo(cookie, API_HOST));
      const keep = index >= 0 ? state.cookies[index] : null;
      state.cookies = state.cookies.filter((cookie) => !(cookie.name === name && sentTo(cookie, API_HOST)));
      if (!fresh) continue;
      state.cookies.splice(index >= 0 ? index : state.cookies.length, 0, keep ? { ...keep, value: fresh.value, expires: fresh.expires } : fresh);
    }
    await storage.put(key, seal(new TextEncoder().encode(JSON.stringify(state)), key), "application/octet-stream", this.userId);
  }

  private async assess(method: "GET" | "POST", path: string, params: Record<string, string>, body: unknown): Promise<Sent> {
    const url = this.url("assess", path, params);
    return this.send(url, { method, headers: this.headers(url, body === undefined ? {} : { "content-type": "application/json" }), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  /** The screening widget's own sign-in to Hirist's screening service, with the session check's token. */
  async screeningSignIn() {
    const reply = await this.assess("POST", "/login", {}, { userId: this.seekerId, token: this.token, type: "j" });
    if (reply.status < 200 || reply.status >= 300) throw new DirectUnsure(`Hirist's screening sign-in answered ${hiristShape(reply)}`, "screening_login");
  }

  /** The job's screening questions, as the widget asks for them when the screening page opens. Names the job: after the submit gate. */
  /** Hirist's job page call (`GET /job/detail?jobcode=`, read-only, as its page makes it on every view). */
  detail(jobId: string) {
    return this.api("GET", "/job/detail", { jobcode: jobId }, undefined, true);
  }

  questionnaire(jobId: string) {
    return this.assess("GET", "/questionnaire", { associationPublished: jobId, invocation: "1", seeker: String(this.seekerId) }, undefined);
  }

  /** The answers, as the widget sends them. Never sent twice on no answer: Hirist may have taken them. */
  questionResponse(body: unknown) {
    return this.assess("POST", "/questionResponse", {}, body);
  }

  /** The screening page's last step before the apply (`POST /job/assessment_complete`). */
  assessmentComplete(jobId: string) {
    return this.api("POST", "/job/assessment_complete", { jobcode: jobId }, {}, true);
  }

  /**
   * Hirist's apply (`POST /job/apply?jobcode=<id>`), with no cover letter (the page sends the profile's stored one when it
   * has one). Sent again when Hirist did not answer: "already applied" then confirms it.
   */
  apply(jobId: string) {
    return this.api("POST", "/job/apply", { jobcode: jobId }, {}, true);
  }

  /** Ends the conversation: the proxy bytes are kept (ProxyWindow, site "hirist-direct"). */
  async close() {
    if (this.forwarder) {
      const counted = this.forwarder.bytes();
      void recordProxyWindow("hirist-direct", this.userId, counted.up, counted.down, true);
      console.log(`proxy: …${this.userId.slice(-6)} hirist-direct ${(counted.up + counted.down) / 1000} kB in ${((Date.now() - this.started) / 1000).toFixed(1)} s${this.renewed ? " (sign-in renewed)" : ""}`);
    }
    await this.forwarder?.close().catch(() => undefined);
  }
}
