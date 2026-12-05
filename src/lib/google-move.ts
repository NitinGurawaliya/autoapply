/**
 * Y12 (docs/whatsapp-onboarding/TDD.md 4.5 S4, 8): the move off Google. While `PHONE_SIGNIN` is on, sign-in is the
 * number; for the 30 days to GOOGLE_SIGNIN_UNTIL (a date, YYYY-MM-DD, the last day in India) /sign-in keeps "Signed up
 * with Google before?" and /add-number offers Later. Empty: no Google line. Y16 removes the provider after that day.
 */

/** The end of the last day of the move (23:59:59 in India, UTC+5:30), or null when none is set. */
export function googleSignInUntil(): Date | null {
  const value = process.env.GOOGLE_SIGNIN_UNTIL?.trim();
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const end = new Date(`${value}T23:59:59+05:30`);
  return Number.isNaN(end.getTime()) ? null : end;
}

export function googleMoveOpen(now = new Date()) {
  const until = googleSignInUntil();
  return until !== null && now.getTime() <= until.getTime();
}

/** "4 January": the first day the number is the only way in (the day after the last day of the move). */
export function numberOnlyFrom(): string | null {
  const until = googleSignInUntil();
  if (!until) return null;
  const next = new Date(until.getTime() + 1000);
  return next.toLocaleDateString("en-IN", { day: "numeric", month: "long", timeZone: "Asia/Kolkata" });
}
