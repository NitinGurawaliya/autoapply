import { employerKey, feedHistory, loadRules, roleKey } from "@/modules/governance";

// A job the swipe check would refuse before Apply is tapped (owner, 28 Nov: "it shows already applied only after I click
// Apply"): the same role already applied to, even listed under another id or board, or the employer at its weekly limit.
// Read once per page from the same history the feed uses to leave these jobs out (feedHistory), so a card says so up front.

export type Held = { roles: Set<string>; companiesAtCap: Set<string>; cap: number };

/** The person's applications, as the sets the swipe check compares against. */
export async function heldHistory(userId: string): Promise<Held> {
  const cap = loadRules().max_per_company_per_week;
  return { ...(await feedHistory(userId, cap)), cap };
}

/** Why Apply can't work on this job, in a few words; null when it can. `company` names the employer in the weekly-limit line. */
export function heldReason(held: Held, job: { employerId: string | null; companyId: string; title: string }, company: string): string | null {
  const key = employerKey(job);
  if (held.roles.has(roleKey(key, job.title))) return "You already applied to this role";
  if (held.companiesAtCap.has(key)) return `Weekly limit reached at ${company}: your agent can apply again next week`;
  return null;
}
