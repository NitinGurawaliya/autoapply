// Phase B (docs/payments/TDD.md 4.3, 7): who is Pro, for every Dodo status. Pure, no database.
// npx tsx scripts/billing-entitlement-test.ts
import { entitled, entitledUntil, planFrom, STALE_GRACE_MS } from "../src/modules/billing/entitlement";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const now = new Date("2026-12-09T12:00:00Z");
const day = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(now.getTime() + ms);
const paid = at(-10 * day);

ok("active, renews in 20 days: Pro", entitled({ status: "active", paidThrough: at(20 * day), activatedAt: paid }, now));
ok("active, no date yet: Pro", entitled({ status: "active", paidThrough: null }, now));
ok("active, renewal a day late (not heard yet): still Pro", entitled({ status: "active", paidThrough: at(-day), activatedAt: paid }, now));
ok("active, renewal past the 3-day grace: Free", !entitled({ status: "active", paidThrough: at(-STALE_GRACE_MS - 1000), activatedAt: paid }, now));
ok("past_due (Dodo's grace period): Pro", entitled({ status: "past_due", paidThrough: at(-day), activatedAt: paid }, now));
ok("cancelled, paid month runs 5 more days: Pro", entitled({ status: "cancelled", paidThrough: at(5 * day), activatedAt: paid }, now));
ok("cancelled, paid month over: Free", !entitled({ status: "cancelled", paidThrough: at(-1000), activatedAt: paid }, now));
ok("cancelled before it was ever paid: Free", !entitled({ status: "cancelled", paidThrough: at(25 * day), activatedAt: null }, now));
for (const status of ["pending", "on_hold", "paused", "failed", "expired", "something_new"]) {
  ok(`${status}: Free`, !entitled({ status, paidThrough: at(20 * day), activatedAt: paid }, now));
}
ok("no subscriptions: Free", planFrom([], now) === "free");
ok("a failed one and an active one: Pro", planFrom([{ status: "failed", paidThrough: null }, { status: "active", paidThrough: at(day), activatedAt: paid }], now) === "pro");
ok("until: the latest paid-through date among entitled rows", entitledUntil([{ status: "active", paidThrough: at(3 * day), activatedAt: paid }, { status: "cancelled", paidThrough: at(9 * day), activatedAt: paid }, { status: "on_hold", paidThrough: at(30 * day) }], now)?.getTime() === at(9 * day).getTime());

console.log(failed === 0 ? "PASS billing-entitlement-test" : `FAIL billing-entitlement-test (${failed})`);
process.exit(failed === 0 ? 0 : 1);
