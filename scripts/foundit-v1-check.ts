// F4 V1 (docs/foundit/TASKS.md#f4, docs/foundit/TDD.md 13.5): does Foundit take a user's saved sign-in from the worker,
// with no browser, through the user's own proxy? Read-only: one GET, no application, nothing written back.
//
// NEVER call /job-detail/api/canJobApply here (14 Dec): despite its name it APPLIES. A 200 from it is Foundit's "applied
// successfully" (the job page shows that toast for it), and the next call answers 400 DUPLICATE_APPLY. Two of the owner's
// jobs were applied to that way by this check's first version. Only the apply adapter may call it, after check('submit').
//
// npx tsx scripts/foundit-v1-check.ts --email you@example.com
//   Needs the user's Foundit connect done (SiteConnection foundit = connected), BROWSER_STATE_KEY and SIGNED_IN_PROXY_URL
//   (the screen worker's env). Sends, with the saved Foundit cookies, through the user's proxy:
//     1. GET /seeker-profile/api/rioMe              the page's own "who am I": 200 signed in, 401 signed out
//   Prints each status, the answer's shape (key names, never values), whether Akamai refused it, and the proxy bytes. Never
//   prints a cookie, a name, a number or an email, and never saves the jar back (a reply's cookies are dropped).
import { db } from "../src/lib/db";
import { sealKeyReady, unseal } from "../src/lib/sealed";
import { storage } from "../src/lib/storage";
import { call } from "../src/modules/apply/sites/naukriDirect";
import { startForwarder, type Forwarder } from "../src/modules/apply/proxy-forwarder";
import { egressFor, getConnection, onSiteDomain, siteStateKey } from "../src/modules/sources";

const FOUNDIT = "https://www.foundit.in";
const USER_AGENT = process.env.NAUKRI_DIRECT_UA?.trim() || "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

type Cookie = { name: string; value: string; domain: string; expires: number };

function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

/** Key names only, two levels down: what the answer is, never what it says. */
function shape(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.length ? [shape(value[0], depth + 1)] : [];
  if (value && typeof value === "object") return depth >= (process.argv.includes("--deep") ? 4 : 2) ? "{…}" : Object.fromEntries(Object.keys(value).slice(0, process.argv.includes("--deep") ? 80 : 20).map((key) => [key, shape((value as Record<string, unknown>)[key], depth + 1)]));
  return typeof value;
}

(async () => {
  const email = arg("email");
  if (!email) throw new Error("usage: --email <user's email>");
  if (!sealKeyReady()) throw new Error("BROWSER_STATE_KEY is not set here; run this where the connect runs");
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new Error("no such user");
  const connection = await getConnection(user.id, "foundit");
  console.log(`connection: ${connection?.status ?? "none"}`);
  if (connection?.status !== "connected") throw new Error("connect Foundit first");
  const key = siteStateKey(user.id, "foundit");
  const file = await storage.get(key);
  const plain = file ? unseal(file.bytes, key) : null;
  if (!plain) throw new Error("the saved Foundit sign-in does not open here");
  const jar = (JSON.parse(Buffer.from(plain).toString("utf8")) as { cookies?: Cookie[] }).cookies ?? [];
  const now = Date.now() / 1000;
  const live = jar.filter((cookie) => onSiteDomain(cookie.domain, "foundit") && (cookie.expires < 0 || cookie.expires > now));
  console.log(`saved cookies: ${live.length} (names: ${[...new Set(live.map((cookie) => cookie.name))].sort().join(", ")})`);

  const egress = egressFor(user.id, "foundit");
  let forwarder: Forwarder | null = null;
  if (egress) {
    if (!egress.server.startsWith("http://")) throw new Error("this proxy kind is only for the browser");
    const upstream = new URL(egress.server);
    forwarder = await startForwarder({ host: upstream.hostname, port: Number(upstream.port), username: egress.username, password: egress.password });
  } else console.log("proxy: off (SIGNED_IN_PROXY_URL=off): direct from this machine");
  const headers = {
    accept: "application/json, text/plain, */*",
    "accept-language": "en-GB,en;q=0.9",
    "user-agent": USER_AGENT,
    referer: `${FOUNDIT}/`,
    cookie: live.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
  };
  try {
    for (const path of ["/seeker-profile/api/rioMe"]) {
      const started = Date.now();
      const res = await call(`${FOUNDIT}${path}`, { method: "GET", headers }, forwarder?.port ?? null);
      let json: unknown = null;
      try {
        json = res.text ? JSON.parse(res.text) : null;
      } catch {
        /* an HTML page */
      }
      const akamai = json === null && /access denied|reference #/i.test(res.text.slice(0, 2000));
      const setNames = [res.headers["set-cookie"] ?? []].flat().map((line) => String(line).split("=")[0]);
      console.log(`${path.split("?")[0]}: ${res.status} in ${Date.now() - started} ms, ${res.text.length} B${akamai ? ", AKAMAI REFUSED" : ""}${json === null && !akamai ? ", not JSON" : ""}`);
      if (json !== null) console.log(`  shape: ${JSON.stringify(shape(json))}`);
      if (setNames.length) console.log(`  set-cookie names (dropped, not saved): ${setNames.join(", ")}`);
    }
    const bytes = forwarder?.bytes();
    if (bytes) console.log(`proxy bytes: ${bytes.up + bytes.down} (up ${bytes.up}, down ${bytes.down})`);
  } finally {
    await forwarder?.close();
    await db.$disconnect();
  }
})().catch((error) => {
  console.error(`FAIL foundit-v1-check: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
