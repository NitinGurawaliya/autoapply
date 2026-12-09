// Phase B (docs/payments/TDD.md 5): Pro's price as the user sees it, in whole rupees. Dodo's product
// (DODO_PRO_PRODUCT_ID) is the charge; checkout refuses to open when the two differ (checkout.ts), so nobody is shown
// one price and charged another. NEXT_PUBLIC_PRO_PRICE_INR sets it (owner, 9 Dec: ₹1 while users test); unset, ₹399.
// Pure, so client components may import it from this path (NEXT_PUBLIC_ is built into the browser code).
const configured = Number(process.env.NEXT_PUBLIC_PRO_PRICE_INR);
export const PRO_PRICE_INR = Number.isInteger(configured) && configured > 0 ? configured : 399;
export const PRO_PRICE = `₹${PRO_PRICE_INR}`;
/** Rounded per-day framing (₹399 over 30 days is about ₹13); null when it would round to nothing. */
export const PRO_PER_DAY: string | null = PRO_PRICE_INR >= 30 ? `₹${Math.round(PRO_PRICE_INR / 30)}` : null;
/** Minutes a by-hand application takes, for "N forms is about H hours" (TDD 5). */
export const MINUTES_PER_FORM = 20;

/** "9 Jan" from an ISO date, in India's calendar. */
export function shortDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

/** One job Pro unlocks, as the paywall lists it (billing/matches.ts builds them). */
export type MatchRow = { id: string; title: string; company: string; city: string; score: number; reason: string; logoUrl: string | null };
