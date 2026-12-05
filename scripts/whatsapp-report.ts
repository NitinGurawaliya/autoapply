// Phase Y (docs/whatsapp/TDD.md 4.11, Y6): one line for the last 7 days of SwipeApply on WhatsApp. Linked users, messages out
// by kind and in, applies from the chat, answers given in the chat against the app, STOPs, the agent's turns (by what it did,
// its fallbacks and refusals) and the estimated template cost (templates sent x WHATSAPP_TEMPLATE_RATE_INR). Y15 adds the
// onboarding line: starts, done, first cards, the median and p90 seconds to done and to the first card, and sign-in codes
// sent against verified (an alarm past 3 to 1). Reads only;
// counts, never a number or a text. npx tsx scripts/whatsapp-report.ts [--days 7]
import { db } from "../src/lib/db";

function arg(name: string) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

async function main() {
  const days = Math.max(1, Number(arg("--days") ?? 7) || 7);
  const since = new Date(Date.now() - days * 24 * 3600_000);
  const [linked, stopped, out, inbound, failed, funnel, answers] = await Promise.all([
    db.whatsAppLink.count({ where: { optedOutAt: null } }),
    db.whatsAppLink.count({ where: { optedOutAt: { gte: since } } }),
    db.whatsAppMessage.groupBy({ by: ["kind"], where: { direction: "out", createdAt: { gte: since } }, _count: { _all: true } }),
    db.whatsAppMessage.count({ where: { direction: "in", userId: { not: null }, createdAt: { gte: since } } }),
    db.whatsAppMessage.count({ where: { direction: "out", status: "failed", createdAt: { gte: since } } }),
    db.funnelEvent.groupBy({ by: ["step", "detail"], where: { step: { in: ["whatsapp_apply", "whatsapp_answer", "whatsapp_agent", "whatsapp_drop", "whatsapp_digest"] }, at: { gte: since } }, _count: { _all: true } }),
    db.applicationEvent.findMany({ where: { type: "answer", createdAt: { gte: since } }, select: { message: true } }),
  ]);
  const [onboarding, codesSent, codesVerified] = await Promise.all([
    db.funnelEvent.findMany({ where: { step: { in: ["whatsapp_onboard_start", "whatsapp_onboard_done", "whatsapp_onboard_first_card"] }, at: { gte: since } }, select: { step: true, detail: true } }),
    db.phoneCode.count({ where: { createdAt: { gte: since }, purpose: { in: ["signin", "link", "change"] } } }),
    db.phoneCode.count({ where: { createdAt: { gte: since }, purpose: { in: ["signin", "link", "change"] }, usedAt: { not: null } } }),
  ]);

  const byKind = new Map(out.map((row) => [row.kind, row._count._all]));
  const outTotal = [...byKind.values()].reduce((sum, n) => sum + n, 0);
  const templates = [...byKind.entries()].filter(([kind]) => kind.startsWith("template:")).reduce((sum, [, n]) => sum + n, 0);
  const kinds = [...byKind.entries()].sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${kind.replace(/^template:swipeapply_/, "t:")} ${n}`).join(", ");

  const step = (name: string) => funnel.filter((row) => row.step === name).reduce((sum, row) => sum + row._count._all, 0);
  const agentRows = funnel.filter((row) => row.step === "whatsapp_agent");
  const agentBy = (test: (detail: string) => boolean) => agentRows.filter((row) => test(row.detail ?? "")).reduce((sum, row) => sum + row._count._all, 0);
  const agentTurns = step("whatsapp_agent");
  const fallbacks = agentBy((detail) => detail.startsWith("fallback:"));
  const refused = agentBy((detail) => detail.startsWith("refused:"));
  const replaced = agentBy((detail) => detail.endsWith(":replaced"));
  const capped = agentBy((detail) => detail === "cap");
  const acted = agentBy((detail) => !/^(none|status|application|help)(:replaced)?$/.test(detail) && !/^(fallback:|refused:|cap$)/.test(detail));

  const viaChat = answers.filter((row) => /via whatsapp$/.test(row.message ?? "")).length;
  const rate = Number(process.env.WHATSAPP_TEMPLATE_RATE_INR ?? "0.115");
  const cost = (templates * (Number.isFinite(rate) ? rate : 0)).toFixed(2);

  console.log(
    `whatsapp ${days}d: linked ${linked}, out ${outTotal} (${kinds || "none"}; failed ${failed}), in ${inbound}, applies from chat ${step("whatsapp_apply")}, ` +
      `answers chat ${viaChat} vs app ${answers.length - viaChat}, stops ${stopped}, agent ${agentTurns} turns (acted ${acted}, fallback ${fallbacks}, refused ${refused}, replaced ${replaced}, capped ${capped}), ` +
      `templates ${templates} ≈ INR ${cost}`,
  );

  // Y15 (docs/whatsapp-onboarding/TDD.md 4.6, 4.11): the onboarding, in seconds from Get started.
  const seconds = (step: string) =>
    onboarding
      .filter((row) => row.step === step)
      .map((row) => Number(/^seconds:(\d+)$/.exec(row.detail ?? "")?.[1]))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
  const at = (list: number[], q: number) => (list.length ? list[Math.min(list.length - 1, Math.floor(q * list.length))] : null);
  const done = seconds("whatsapp_onboard_done");
  const first = seconds("whatsapp_onboard_first_card");
  const starts = onboarding.filter((row) => row.step === "whatsapp_onboard_start").length;
  const alarm = codesVerified > 0 ? codesSent > 3 * codesVerified : codesSent > 3;
  console.log(
    `whatsapp onboarding ${days}d: started ${starts}, done ${done.length}, first cards ${first.length}, ` +
      `to done median ${at(done, 0.5) ?? "-"} s p90 ${at(done, 0.9) ?? "-"} s, to first card median ${at(first, 0.5) ?? "-"} s, ` +
      `codes sent ${codesSent} verified ${codesVerified}${alarm ? " ALARM: codes sent over 3x verified" : ""}`,
  );
}

main()
  .catch((error: unknown) => {
    console.log(`whatsapp-report failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
