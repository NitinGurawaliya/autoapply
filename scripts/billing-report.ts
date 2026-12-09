// Phase B (docs/payments/TDD.md 4.7): what needs a look in billing. Read-only. npx tsx scripts/billing-report.ts
import { db } from "../src/lib/db";
import { planFrom } from "../src/modules/billing/entitlement";

async function main() {
  const [byStatus, unprocessed, unknownUser, openAttempts, failedAttempts, renewing] = await Promise.all([
    db.subscription.groupBy({ by: ["status"], _count: true }),
    db.billingEvent.findMany({ where: { processedAt: null }, select: { id: true, type: true, attempts: true, error: true, receivedAt: true }, orderBy: { receivedAt: "asc" }, take: 20 }),
    db.billingEvent.count({ where: { error: "unknown_user" } }),
    db.checkoutAttempt.count({ where: { status: "open" } }),
    db.checkoutAttempt.groupBy({ by: ["error"], where: { status: "failed" }, _count: true }),
    db.subscription.findMany({ where: { status: { in: ["active", "past_due", "on_hold", "pending"] }, cancelAtPeriodEnd: false }, select: { userId: true, status: true, paidThrough: true, activatedAt: true } }),
  ]);
  console.log("subscriptions by status:", Object.fromEntries(byStatus.map((row) => [row.status, row._count])));
  const users = new Map<string, typeof renewing>();
  for (const sub of renewing) users.set(sub.userId, [...(users.get(sub.userId) ?? []), sub]);
  const pro = [...users.values()].filter((subs) => planFrom(subs) === "pro").length;
  const doubles = [...users.entries()].filter(([, subs]) => subs.filter((s) => s.status === "active" || s.status === "past_due").length > 1);
  console.log(`renewing users: ${users.size}, Pro now: ${pro}`);
  console.log(`users paying twice (cancel one in Dodo and refund): ${doubles.length}${doubles.length ? ` -> ${doubles.map(([id]) => id).join(", ")}` : ""}`);
  console.log(`open checkouts: ${openAttempts}; failed by reason:`, Object.fromEntries(failedAttempts.map((row) => [row.error ?? "unknown", row._count])));
  console.log(`webhooks for nobody we know: ${unknownUser}`);
  console.log(`webhooks not processed (Dodo retries these): ${unprocessed.length}`);
  for (const e of unprocessed) console.log(`  ${e.receivedAt.toISOString()} ${e.type} attempts=${e.attempts} ${e.error ?? ""}`);
  await db.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
