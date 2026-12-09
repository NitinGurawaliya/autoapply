// Phase B (docs/payments/TDD.md 5): Pro's price as the user sees it. Dodo's product (DODO_PRO_PRODUCT_ID) is the
// charge; this is only the words. Pure, so client components may import it from this path.
export const PRO_PRICE_INR = 399;
export const PRO_PRICE = `₹${PRO_PRICE_INR}`;
/** Rounded per-day framing: ₹399 over 30 days. */
export const PRO_PER_DAY = `₹${Math.round(PRO_PRICE_INR / 30)}`;
/** Minutes a by-hand application takes, for "N forms is about H hours" (TDD 5). */
export const MINUTES_PER_FORM = 20;

/** "9 Jan" from an ISO date, in India's calendar. */
export function shortDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

/** One job Pro unlocks, as the paywall lists it (billing/matches.ts builds them). */
export type MatchRow = { id: string; title: string; company: string; city: string; score: number; reason: string; logoUrl: string | null };
