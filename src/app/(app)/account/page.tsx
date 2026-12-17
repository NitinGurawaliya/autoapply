import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { TitleTopBar } from "@/components/patterns/top-bar";
import { currentBrief } from "@/modules/profile";
import { accountRows, employerAccountsPermission, hasApplicationPassword } from "@/modules/accounts";
import { sourcesOverview } from "@/modules/sources";
import { AccountActions } from "./account-actions";
import { BriefSection } from "./brief-section";
import { ConnectedSites } from "./connected-sites";
import { EmployerAccounts } from "./employer-accounts";
import { WhatsAppCard } from "@/components/account/whatsapp-card";
import { whatsappEnabled } from "@/modules/whatsapp";
import { billingView, proPlanOn } from "@/modules/billing";
import { PlanSection } from "./plan-section";

export default async function AccountPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  // All read together: each trip to the database is ~250 ms from India.
  const [profile, sources, brief, rows, password, allowed, billing] = await Promise.all([
    db.profile.findUnique({ where: { userId: user.id }, select: { resumeKey: true, avoid: true } }),
    sourcesOverview(user.id),
    // The brief is rebuilt from the profile on the way (a write only when it changed); a failure shows in its own card. Null without a profile.
    currentBrief(user.id).then((result) => ({ brief: result?.brief ?? null, learned: result?.learned ?? [], failed: false }), () => ({ brief: null, learned: [], failed: true })),
    // Phase V: the employer accounts the agent made, and whether their password exists yet (never the password itself here).
    accountRows(user.id),
    hasApplicationPassword(user.id),
    employerAccountsPermission(user.id),
    proPlanOn() ? billingView(user.id).catch(() => null) : null,
  ]);
  return (
    <>
      <TitleTopBar title="Account and data" sub={`${user.email ? `Signed in as ${user.email}.` : "No email yet."} Your data is yours: take a copy or remove it.`} />
      <AccountActions hasResume={Boolean(profile?.resumeKey)}>
        {/* Phase B: the plan, only while Pro is switched on (PRO_PLAN=1, docs/payments/TDD.md 9). */}
        {billing ? <PlanSection initial={billing} /> : null}
        <ConnectedSites initial={sources} />
        <BriefSection brief={brief.brief} avoid={profile?.avoid ?? []} learned={brief.learned} failed={brief.failed} />
        <EmployerAccounts accounts={rows} passwordSet={password.set} allowed={allowed} />
        {/* Phase Y: off unless WHATSAPP_ENABLED=1 (docs/whatsapp/TDD.md 4.13). */}
        {whatsappEnabled() ? <WhatsAppCard /> : null}
      </AccountActions>
    </>
  );
}
