// Phase B (docs/payments/TDD.md 4.4, 7): Dodo's webhook signature check, every way it must refuse. Pure, no database.
// npx tsx scripts/billing-signature-test.ts
import { randomBytes } from "node:crypto";
import { sign, verifyWebhook } from "../src/modules/billing/signature";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const secret = `whsec_${randomBytes(24).toString("base64")}`;
const other = `whsec_${randomBytes(24).toString("base64")}`;
const body = JSON.stringify({ business_id: "bus_x", type: "subscription.active", timestamp: new Date().toISOString(), data: { subscription_id: "sub_1" } });
const now = Date.now();
const ts = String(Math.floor(now / 1000));
const id = "msg_test_1";
const good = `v1,${sign(secret, id, ts, body)}`;
const headers = (signature: string | null, timestamp: string | null = ts, webhookId: string | null = id) => ({ id: webhookId, timestamp, signature });

const verdict = (h: ReturnType<typeof headers>, s: string | undefined = secret, b = body, at = now) => verifyWebhook(b, h, s, at);
const reason = (v: ReturnType<typeof verifyWebhook>) => (v.ok ? "ok" : v.reason);

ok("a good signature passes", verdict(headers(good)).ok);
ok("the key without whsec_ also works", verdict(headers(good), secret.replace(/^whsec_/, "")).ok);
ok("a wrong secret is refused", reason(verdict(headers(good), other)) === "bad_signature");
ok("a changed body is refused", reason(verdict(headers(good), secret, body.replace("sub_1", "sub_2"))) === "bad_signature");
ok("a changed webhook-id is refused", reason(verdict(headers(good, ts, "msg_test_2"))) === "bad_signature");
ok("a timestamp 6 minutes old is refused", reason(verdict(headers(good), secret, body, now + 6 * 60 * 1000)) === "stale");
ok("a timestamp 6 minutes ahead is refused", reason(verdict(headers(good), secret, body, now - 6 * 60 * 1000)) === "stale");
ok("4 minutes off still passes", verdict(headers(good), secret, body, now + 4 * 60 * 1000).ok);
ok("several signatures, one good, passes", verdict(headers(`v1,${sign(other, id, ts, body)} ${good}`)).ok);
ok("a v2 signature is not read as v1", reason(verdict(headers(good.replace("v1,", "v2,")))) === "bad_signature");
ok("a rotated pair of secrets: the old one still passes", verdict(headers(good), `${other},${secret}`).ok);
ok("missing signature header is refused", reason(verdict(headers(null))) === "missing_headers");
ok("missing id header is refused", reason(verdict(headers(good, ts, null))) === "missing_headers");
ok("a non-numeric timestamp is refused", reason(verdict(headers(good, "12abc"))) === "bad_timestamp");
ok("no secret configured refuses everything", reason(verifyWebhook(body, headers(good), undefined, now)) === "no_secret" && reason(verdict(headers(good), " , ")) === "no_secret");
ok("a truncated signature is refused", reason(verdict(headers(good.slice(0, -4)))) === "bad_signature");
ok("an empty v1 is refused", reason(verdict(headers("v1,"))) === "bad_signature");

console.log(failed === 0 ? "PASS billing-signature-test" : `FAIL billing-signature-test (${failed})`);
process.exit(failed === 0 ? 0 : 1);
