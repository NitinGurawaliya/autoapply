/**
 * Whether the journey's signed-out upload is on (docs/journey/TDD.md 4.5): GUEST_ONBOARDING=1, and only with
 * PHONE_SIGNIN=1 (the claim needs it). Env only, no database, so the proxy and the public site's buttons can read it.
 */
export function guestOnboardingEnabled(env: Record<string, string | undefined> = process.env) {
  return env.GUEST_ONBOARDING === "1" && env.PHONE_SIGNIN === "1";
}
