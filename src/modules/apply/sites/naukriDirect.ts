import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { db } from "@/lib/db";
import { seal, unseal } from "@/lib/sealed";
import { storage } from "@/lib/storage";
import { egressFor, onSiteDomain, siteStateKey } from "@/modules/sources";
import { recordProxyWindow } from "../browser";
import { startForwarder, type Forwarder } from "../proxy-forwarder";
import { shapeOf } from "./naukriChat";

// Naukri's own apply and chat requests, sent with the user's sealed Naukri session through the user's own residential
// proxy, with no browser (docs/naukri/TDD.md 13.18 spike, 13.19 design; NAUKRI_DIRECT_APPLY=1, off by default). Sends
// exactly what Naukri's page sends (its workflow SDK and chat bundle, read 14 Dec): no value of the page's own making
// (nkparam, reCAPTCHA) is made here, and a check or a refusal is never answered. The runner decides every answer and
// status (runner.ts runNaukriDirect); anything this file is not sure of is "unsure", and the run goes to the browser.

const NAUKRI = "https://www.naukri.com";
const APPLY_PATH = "/cloudgateway-workflow/workflow-services/apply-workflow/v1/apply";
const RESPOND_PATH = "/cloudgateway-chatbot/chatbot-services/botapi/v5/respond";
// Naukri's own sign-in check, which its pages call: with a spent access token it sets a new one from the refresh cookie.
const RENEW_PATH = "/central-login-services/v0/credentials/login-status";
// The mock Naukri services (app/mock/naukri) for test profiles and tests: the same paths under this app.
const MOCK_NAUKRI_PATH = "/mock/naukri";
const TIMEOUT_MS = 30_000;
// The page's own fixed headers for these calls (the job page's y("apply"), the SDK's fetch, the drawer's apiConfig).
const APP_HEADERS = { appId: "121", clientId: "d3skt0p", systemid: "jobseeker" };
// The stealthy Chrome's kind of browser (Chrome on the worker's own system), as Naukri's page would send it.
const USER_AGENT = process.env.NAUKRI_DIRECT_UA?.trim() || "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

/**
 * The run cannot go on directly, for a reason that is not the user's; the runner applies in the browser instead. `code`
 * is the fallback's reason in its event (data.fallback), which scripts/naukri-direct-report.ts counts each week.
 */
export class DirectUnsure extends Error {
  constructor(message: string, readonly code: string = "unsure") {
    super(message);
  }
}
/** Naukri or the proxy did not answer (no reply, or a gateway's 502–504): the request may be sent again. */
export class DirectTransient extends DirectUnsure {
  constructor(message: string) {
    super(message, "naukri_down");
  }
}

// Waits before an apply is sent again after no answer (14 Dec, live: a proxy 504 mid-run; the page loaded nothing either).
const RETRY_WAITS_MS = [2_000, 6_000];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Cookie = { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: "Strict" | "Lax" | "None" };
type Jar = { cookies: Cookie[]; origins: unknown[] };

export type DirectReply = { status: number; json: unknown; ms: number };

type Raw = { status: number; headers: IncomingHttpHeaders; text: string };

/** A CONNECT tunnel to host:443 through the local forwarder (proxy-forwarder.ts, which adds the user's proxy sign-in). */
function tunnel(proxyPort: number, host: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: proxyPort, method: "CONNECT", path: `${host}:443`, headers: { host: `${host}:443` }, timeout: TIMEOUT_MS });
    req.once("connect", (res, socket) => (res.statusCode === 200 ? resolve(socket) : (socket.destroy(), reject(new Error(`the proxy answered ${res.statusCode}`)))));
    req.once("timeout", () => req.destroy(new Error("the proxy did not answer")));
    req.once("error", reject);
    req.end();
  });
}

/** One request with Node's own http/https: through the forwarder's tunnel for https, direct otherwise (mock, "off"). Also scripts/foundit-v1-check.ts. */
export async function call(url: string, init: { method: string; headers: Record<string, string>; body?: string }, proxyPort: number | null): Promise<Raw> {
  const target = new URL(url);
  const secure = target.protocol === "https:";
  const socket = secure && proxyPort !== null ? await tunnel(proxyPort, target.hostname) : null;
  const send = secure ? httpsRequest : httpRequest;
  return new Promise<Raw>((resolve, reject) => {
    const req = send(
      target,
      {
        method: init.method,
        headers: { ...init.headers, ...(init.body !== undefined ? { "content-length": String(Buffer.byteLength(init.body)) } : {}) },
        timeout: TIMEOUT_MS,
        ...(socket ? { createConnection: () => tlsConnect({ socket, servername: target.hostname }) } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          // Compressed only when the caller asked for it (accept-encoding): LinkedIn's form state is 539 kB unpacked.
          try {
            const raw = Buffer.concat(chunks);
            const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
            const bytes = encoding === "gzip" ? gunzipSync(raw) : encoding === "br" ? brotliDecompressSync(raw) : encoding === "deflate" ? inflateSync(raw) : raw;
            resolve({ status: res.statusCode ?? 0, headers: res.headers, text: bytes.toString("utf8") });
          } catch (error) {
            reject(error);
          }
        });
        res.on("error", reject);
      },
    );
    req.once("timeout", () => req.destroy(new Error("timed out")));
    req.once("error", reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  }).finally(() => socket?.destroy());
}

/** Whether the flag is on (NAUKRI_DIRECT_APPLY=1). Off by default: every Naukri apply is the browser's. */
export function naukriDirectOn(env: Record<string, string | undefined> = process.env) {
  return env.NAUKRI_DIRECT_APPLY?.trim() === "1";
}

// The domains whose cookies a request to www.naukri.com carries (cookieHeader), where a name must be there only once.
const SENT = (domain: string) => ["naukri.com", "www.naukri.com"].includes(domain.replace(/^\./, "").toLowerCase());
// Akamai's bot cookies belong to the browser that earned them; never written into the saved sign-in from here.
const AKAMAI = /^(_abck|ak_bmsc|bm_[a-z]+)$/i;

/**
 * Set-Cookie lines applied to a Playwright-style jar for www.naukri.com: a renewed cookie replaces every cookie of its
 * name that the request carried, keeping the first one's domain, path and flags (the browser's own), so there is one
 * of each; an expired one is dropped. Returns the names it changed. Pure; checked by scripts/naukri-adapter-test.ts.
 * 14 Dec: a renewal merged by name and domain left the old cookie beside the new one (Set-Cookie with another domain
 * than the browser's); the browser then sent both and Naukri read the spent one: the user was signed out.
 */
export function mergeSetCookies(jar: Cookie[], lines: string[], now = Date.now() / 1000): string[] {
  const changed: string[] = [];
  for (const line of lines) {
    const [pair, ...attributes] = line.split(";").map((part) => part.trim());
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const cookie: Cookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1), domain: "www.naukri.com", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" };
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
    if (!onSiteDomain(cookie.domain, "naukri")) continue;
    changed.push(cookie.name);
    const same = (c: Cookie) => c.name === cookie.name && (SENT(c.domain) ? SENT(cookie.domain) : c.domain === cookie.domain && c.path === cookie.path);
    const index = jar.findIndex(same);
    const keep = index >= 0 ? jar[index] : null;
    for (let at = jar.length - 1; at >= 0; at -= 1) if (same(jar[at])) jar.splice(at, 1);
    if (cookie.expires >= 0 && cookie.expires <= now) continue;
    const renewed = keep ? { ...keep, value: cookie.value, expires: cookie.expires } : cookie;
    jar.splice(index >= 0 ? index : jar.length, 0, renewed);
  }
  return changed;
}

/** Names a request to www.naukri.com would carry twice (none, after mergeSetCookies). */
export function doubledNames(jar: Cookie[], now = Date.now() / 1000) {
  const names = jar.filter((cookie) => (cookie.expires < 0 || cookie.expires > now) && SENT(cookie.domain)).map((cookie) => cookie.name);
  return [...new Set(names.filter((name, at) => names.indexOf(name) !== at))];
}

/** The cookies a request to www.naukri.com carries now. */
export function cookieHeader(jar: Cookie[], now = Date.now() / 1000) {
  return jar
    .filter((cookie) => (cookie.expires < 0 || cookie.expires > now) && SENT(cookie.domain))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

// An access token with room for a whole apply (chat answers included); one closer to its end is left to the browser.
const TOKEN_MARGIN_S = 10 * 60;
const liveToken = (jar: Cookie[], now = Date.now() / 1000, margin = 0) => jar.find((cookie) => cookie.name === "nauk_at" && (cookie.expires < 0 || cookie.expires > now + margin))?.value ?? null;

/**
 * One direct conversation with Naukri for one user: their sealed session, their proxy. `mock`: this app's own mock
 * services (test profiles, tests), with no session, no proxy and no cookies.
 */
export class NaukriDirect {
  readonly started = Date.now();

  private constructor(
    private readonly userId: string,
    private readonly base: string,
    private readonly query: string,
    private readonly jar: Jar | null,
    private readonly forwarder: Forwarder | null,
    /** The refresh cookie as read, so a save never overwrites a session the browser wrote meanwhile. */
    private readonly readRefresh: string | null = null,
  ) {}

  private renewed = false;

  /** Opens the user's session (null jar: nothing saved, the browser's sign-in path handles it). Throws DirectUnsure. */
  static async open(userId: string, options: { mockUrl?: string } = {}): Promise<NaukriDirect> {
    if (options.mockUrl) {
      const url = new URL(options.mockUrl);
      const flow = url.searchParams.get("flow") ?? (url.hash.replace(/^#/, "") || "");
      return new NaukriDirect(userId, `${url.origin}${MOCK_NAUKRI_PATH}`, flow ? `?flow=${encodeURIComponent(flow)}` : "", null, null);
    }
    const key = siteStateKey(userId, "naukri");
    const file = await storage.get(key).catch(() => null);
    const plain = file ? unseal(file.bytes, key) : null;
    if (!plain) throw new DirectUnsure("no saved Naukri sign-in opens here", "no_session");
    let jar: Jar;
    try {
      const parsed = JSON.parse(Buffer.from(plain).toString("utf8")) as Partial<Jar>;
      if (!Array.isArray(parsed.cookies)) throw new Error("no cookies");
      jar = { cookies: parsed.cookies.filter((cookie) => onSiteDomain(cookie.domain, "naukri")), origins: Array.isArray(parsed.origins) ? parsed.origins : [] };
    } catch {
      throw new DirectUnsure("the saved Naukri sign-in is not in the expected shape", "session_shape");
    }
    // The user's own residential proxy, as every Naukri window (browser.ts openBrowser): never the worker's address.
    // egressFor throws EgressRefused when none is set; "off" (development) is direct.
    const egress = egressFor(userId, "naukri");
    let forwarder: Forwarder | null = null;
    if (egress) {
      // The forwarder speaks to an http proxy (the browser's own route, K6); other kinds stay the browser's.
      if (!egress.server.startsWith("http://")) throw new DirectUnsure("this proxy kind is only for the browser", "proxy_kind");
      const upstream = new URL(egress.server);
      forwarder = await startForwarder({ host: upstream.hostname, port: Number(upstream.port), username: egress.username, password: egress.password });
    }
    return new NaukriDirect(userId, NAUKRI, "", jar, forwarder, jar.cookies.find((cookie) => cookie.name === "nauk_rt")?.value ?? null);
  }

  get mock() {
    return this.jar === null;
  }

  /** Proxy bytes so far (zero without a proxy). */
  bytes() {
    const counted = this.forwarder?.bytes() ?? { up: 0, down: 0 };
    return counted.up + counted.down;
  }

  private headers(extra: Record<string, string>) {
    const base: Record<string, string> = { accept: "application/json", "content-type": "application/json", ...APP_HEADERS };
    if (this.mock) return { ...base, ...extra };
    return { ...base, "user-agent": USER_AGENT, "accept-language": "en-GB,en;q=0.9", origin: NAUKRI, referer: `${NAUKRI}/`, cookie: cookieHeader(this.jar!.cookies), ...extra };
  }

  private async send(path: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }): Promise<DirectReply & { setCookies: string[] }> {
    // setCookies: the names this reply changed in the jar.
    const started = Date.now();
    let res: Raw;
    try {
      res = await call(`${this.base}${path}${this.query}`, init, this.forwarder?.port ?? null);
    } catch (error) {
      throw new DirectTransient(`Naukri did not answer (${error instanceof Error ? error.message.slice(0, 80) : "network"})`);
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) throw new DirectTransient(`Naukri did not answer (its gateway answered ${res.status})`);
    const text = res.text;
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* an HTML page: Akamai's "Access Denied", a login page */
    }
    const setCookies = [res.headers["set-cookie"] ?? []].flat().map(String);
    // This run's later requests carry them; only a verified renewal is written back (ensureLiveToken).
    const changed = this.jar && setCookies.length > 0 ? mergeSetCookies(this.jar.cookies, setCookies) : [];
    return { status: res.status, json, ms: Date.now() - started, setCookies: changed };
  }

  /**
   * An access token live for a whole apply. One near its end is renewed as Naukri's own page renews it (its sign-in
   * check, with the refresh cookie), then checked: the jar must hold each cookie once, as the browser will send it, and
   * Naukri must say signed in with exactly those. Only then are the renewed sign-in cookies written into the saved
   * session, each over the browser's own (same domain, path, flags), so the next window is signed in with them. Any
   * doubt: DirectUnsure, nothing written, and the browser applies.
   */
  async ensureLiveToken(force = false) {
    if (this.mock || (!force && liveToken(this.jar!.cookies, Date.now() / 1000, TOKEN_MARGIN_S))) return;
    const changed = new Set<string>();
    const renew = await this.send(RENEW_PATH, { method: "GET", headers: this.headers({}) });
    renew.setCookies.forEach((name) => changed.add(name));
    const signedIn = (reply: DirectReply) => reply.status === 200 && (reply.json as { loggedin?: unknown } | null)?.loggedin === true;
    if (!signedIn(renew) || !liveToken(this.jar!.cookies, Date.now() / 1000, force ? 0 : TOKEN_MARGIN_S)) {
      throw new DirectUnsure(`Naukri's own refresh did not renew the sign-in (${renew.status}${signedIn(renew) ? ", no new token" : ", not signed in"})`, "renew_refused");
    }
    const doubled = doubledNames(this.jar!.cookies);
    if (doubled.length > 0) throw new DirectUnsure(`the renewed sign-in holds ${doubled.length} cookie(s) twice`, "renew_doubled");
    const check = await this.send(RENEW_PATH, { method: "GET", headers: this.headers({}) });
    check.setCookies.forEach((name) => changed.add(name));
    if (!signedIn(check)) throw new DirectUnsure(`Naukri did not take the renewed sign-in (${check.status})`, "renew_not_taken");
    this.renewed = true;
    await this.saveRenewed([...changed].filter((name) => !AKAMAI.test(name)));
  }

  /** The renewed cookies written over the saved session's own, read again now; nothing else in it changes. */
  private async saveRenewed(names: string[]) {
    if (names.length === 0) return;
    const connection = await db.siteConnection.findUnique({ where: { userId_site: { userId: this.userId, site: "naukri" } }, select: { status: true } });
    if (!connection || connection.status === "disconnected") return;
    const key = siteStateKey(this.userId, "naukri");
    const file = await storage.get(key);
    const plain = file ? unseal(file.bytes, key) : null;
    if (!plain) throw new DirectUnsure("the saved sign-in could not be read again to keep the renewal", "renew_save");
    const state = JSON.parse(Buffer.from(plain).toString("utf8")) as Jar;
    // The browser wrote the session since this run read it: its cookies are newer than this run's, so leave them.
    if ((state.cookies.find((cookie) => cookie.name === "nauk_rt")?.value ?? null) !== this.readRefresh) return;
    for (const name of names) {
      const fresh = this.jar!.cookies.find((cookie) => cookie.name === name && SENT(cookie.domain));
      const index = state.cookies.findIndex((cookie) => cookie.name === name && SENT(cookie.domain));
      const keep = index >= 0 ? state.cookies[index] : null;
      state.cookies = state.cookies.filter((cookie) => !(cookie.name === name && SENT(cookie.domain)));
      if (!fresh) continue;
      state.cookies.splice(index >= 0 ? index : state.cookies.length, 0, keep ? { ...keep, value: fresh.value, expires: fresh.expires } : fresh);
    }
    await storage.put(key, seal(new TextEncoder().encode(JSON.stringify(state)), key), "application/octet-stream", this.userId);
  }

  private token() {
    return this.mock ? "" : (liveToken(this.jar!.cookies) ?? "");
  }

  /**
   * One request as the page's workflow SDK sends it: a 401 renews the sign-in and sends it once more (the SDK's own
   * refresh, wf.js); with `again`, no answer (DirectTransient) sends it again after a wait, twice at most.
   */
  private async request(path: string, init: () => { method: "POST"; headers: Record<string, string>; body: string }, again: boolean): Promise<DirectReply> {
    let renewed = false;
    for (let wait = 0; ; ) {
      let reply: DirectReply;
      try {
        reply = await this.send(path, init());
      } catch (error) {
        if (!(error instanceof DirectTransient) || !again || wait >= RETRY_WAITS_MS.length) throw error;
        await sleep(RETRY_WAITS_MS[wait]);
        wait += 1;
        continue;
      }
      if (reply.status === 401 && !this.mock && !renewed) {
        renewed = true;
        await this.ensureLiveToken(true);
        continue;
      }
      return { status: reply.status, json: reply.json, ms: reply.ms };
    }
  }

  /**
   * Naukri's apply request, as its workflow SDK sends it (the job page's body; `applyData` after the chat). Sent again
   * when Naukri did not answer: as pressing Apply again, it shows the chat where it stands, or says the job is applied.
   */
  async apply(body: Record<string, unknown>): Promise<DirectReply> {
    return this.request(APPLY_PATH, () => ({ method: "POST", headers: this.headers(this.mock ? {} : { authorization: `ACCESSTOKEN = ${this.token()}` }), body: JSON.stringify(body) }), true);
  }

  /** One answer to the chat bot, as its drawer sends it. Never sent twice on no answer: it may have been taken. */
  async respond(conversation: string, input: { text: string[]; id: string[] }): Promise<DirectReply> {
    const body = { input, appName: conversation, domain: "Naukri", conversation, channel: "web", status: "Fresh", utmSource: "", utmCampaign: "", utmContent: "", deviceType: "WEB" };
    return this.request(RESPOND_PATH, () => ({ method: "POST", headers: this.headers(this.mock ? {} : { authorization: `Bearer ${this.token()}` }), body: JSON.stringify(body) }), false);
  }

  /** Ends the conversation: the proxy bytes are kept (ProxyWindow, site "naukri-direct", beside the windows' "naukri"). */
  async close() {
    if (this.forwarder) {
      const counted = this.forwarder.bytes();
      void recordProxyWindow("naukri-direct", this.userId, counted.up, counted.down, true);
      console.log(`proxy: …${this.userId.slice(-6)} naukri-direct ${(counted.up + counted.down) / 1000} kB in ${((Date.now() - this.started) / 1000).toFixed(1)} s${this.renewed ? " (sign-in renewed)" : ""}`);
    }
    await this.forwarder?.close().catch(() => undefined);
  }
}

/** The page's apply body (the job page's u("apply", …), 14 Dec); `applySrc` as NAUKRI_APPLY_SRC says (13.18). */
export function applyBody(jobId: string, keySkills: string[] = []): Record<string, unknown> {
  return {
    strJobsarr: [jobId],
    logstr: "",
    flowtype: "show",
    crossdomain: true,
    jquery: 1,
    rdxMsgId: "",
    chatBotSDK: true,
    mandatory_skills: keySkills.slice(0, 30),
    optional_skills: [],
    applyTypeId: "107",
    closebtn: "y",
    applySrc: process.env.NAUKRI_APPLY_SRC?.trim() || "jobsearchDesk",
    sid: "",
    mid: "",
  };
}

/** What a reply looked like, for an event: status and key names only, never a value. */
export function replyShape(reply: DirectReply) {
  return `${reply.status} ${shapeOf(reply.json).slice(0, 160)}`;
}
