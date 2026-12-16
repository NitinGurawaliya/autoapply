import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { EVENT_LABEL } from "@/lib/event-labels";
import { explainOutcome } from "@/lib/explain";
import { describeRules } from "@/lib/rule-text";
import { governanceOverview } from "@/modules/governance";
import { planOf, proPlanOn } from "@/modules/billing";
import { SoftChip } from "@/components/ui/chip";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Icon } from "@/components/ui/icons";
import { TitleTopBar } from "@/components/patterns/top-bar";

export const dynamic = "force-dynamic";

function when(date: Date) {
  return date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="box-border flex flex-col gap-1 rounded-card border border-line bg-surface p-3.5 lg:rounded-none lg:border-0 lg:bg-transparent lg:px-0 lg:py-5" data-stat={label}>
      <span className="type-heading leading-none font-semibold ">{value}</span>
      <span className="type-meta font-semibold">{label}</span>
      {hint ? <span className="text-xs leading-[1.4] text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

const card = "m-0 flex list-none flex-col rounded-panel border border-line bg-surface px-4 py-1 lg:rounded-none lg:border-0 lg:border-t lg:bg-transparent lg:px-0";
const row = "flex flex-col gap-1 border-t border-line py-3 first:border-t-0";

export default async function GovernancePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (!user.hasProfile) redirect("/onboarding/resume");
  const [overview, plan] = await Promise.all([
    governanceOverview(user.id),
    // As the feed's DailyUsage: with Pro switched on, a Free user's cap is the free allowance.
    proPlanOn() ? planOf(user.id).then((result) => result.plan, () => "free" as const) : null,
  ]);
  const rules = describeRules(overview.rules);
  const { counters } = overview;
  const cap = plan === "free" ? Math.min(overview.rules.free_applies_per_day, overview.rules.max_applications_per_day) : counters.cap;

  return (
    <>
      <TitleTopBar
        title="Governance"
        sub="The rules the agent has to obey, enforced in code, not just in instructions. Every decision it makes is written down below."
      />
      <div className="flex flex-col gap-5.5 px-5 pt-4 pb-6">
        <section className="flex flex-col gap-2.5" aria-label="Today">
          <Eyebrow as="h2">Today</Eyebrow>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-6 lg:gap-4 lg:border-y lg:border-line">
            <Stat label="Started" value={`${counters.started} of ${cap}`} hint="Applications begun, against the daily limit" />
            <Stat label="Submitted" value={String(counters.submitted)} hint="Sent to a company" />
            <Stat label="Blocked" value={String(counters.blocked)} hint="Stopped by a rule" />
            <Stat label="Questions asked" value={String(counters.asked)} hint="Times it paused to ask you" />
            <Stat label="Answered from your data" value={String(counters.fromData)} hint="Reused, worked out or drafted instead of asking" />
            <Stat label="Rule checks" value={String(counters.checks)} hint="Every one is logged" />
          </div>
          <p className="m-0 text-xs text-muted-foreground">Days run on UTC.</p>
        </section>

        <div className="flex flex-col gap-5.5 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-12">
        <section className="flex flex-col gap-2.5" aria-label="Rules">
          <Eyebrow as="h2">Rules in force · {rules.length}</Eyebrow>
          <ul className={card}>
            {rules.map((rule) => (
              <li key={rule.id} className={row} data-rule={rule.id}>
                <div className="flex items-start justify-between gap-3">
                  <span className="type-body font-semibold">{rule.title}</span>
                  <SoftChip className="h-7.5 shrink-0 type-meta">{rule.value}</SoftChip>
                </div>
                <span className="type-meta leading-[1.45] text-muted-foreground">{rule.meaning}</span>
              </li>
            ))}
          </ul>
        </section>

        <div className="flex flex-col gap-5.5">
        <section className="flex flex-col gap-2.5" aria-label="What was blocked">
          <Eyebrow as="h2">What was blocked, and why</Eyebrow>
          {overview.blocks.length === 0 ? (
            <p className="m-0 rounded-card border border-dashed border-dash px-4 py-4 text-sm text-muted-foreground">
              Nothing has been blocked. When a rule stops an application, it shows up here with the reason.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {overview.blocks.map((block) => {
                const why = explainOutcome("blocked", block.rule);
                return (
                  <li key={block.id} className="rounded-card border border-dashed border-dash" data-block-rule={block.rule ?? ""}>
                    <Link href={`/applications/${block.applicationId}`} className="flex flex-col gap-1 px-3.5 py-3 text-foreground no-underline">
                      <span className="type-body font-semibold">
                        {block.title} <span className="font-normal text-muted-foreground">at {block.company}</span>
                      </span>
                      <span className="flex items-start gap-1.5 type-meta">
                        <Icon name="info" size={14} className="mt-0.5 flex-none" />
                        <span>
                          <span className="font-semibold">{why.headline}.</span> <span className="text-muted-foreground">{block.message}</span>
                        </span>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Rule: {block.rule ?? "unknown"} · {when(block.createdAt)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2.5" aria-label="Latest decisions">
          <Eyebrow as="h2">Latest decisions</Eyebrow>
          {overview.events.length === 0 ? (
            <p className="m-0 rounded-card border border-dashed border-dash px-4 py-4 text-sm text-muted-foreground">
              Nothing yet. Swipe right on a job and each step is recorded here.
            </p>
          ) : (
            <ol className={card}>
              {overview.events.map((event) => (
                <li key={event.id} className={row} data-event-type={event.type}>
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex items-center gap-1.5 type-meta font-semibold">
                      {event.type === "block" || event.type === "error" ? <Icon name="info" size={14} /> : null}
                      {EVENT_LABEL[event.type] ?? event.type}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{when(event.createdAt)}</span>
                  </div>
                  <span className="type-meta break-words text-muted-foreground">
                    {event.rule ? `${event.rule}: ` : ""}
                    {event.message}
                  </span>
                  <Link href={`/applications/${event.applicationId}`} className="self-start type-meta font-semibold text-foreground underline decoration-1 underline-offset-4">
                    {event.title} at {event.company}
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </section>
        </div>
        </div>
      </div>
    </>
  );
}
