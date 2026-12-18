import rulesFile from "../../../config/rules.json";
import { realEmail } from "@/lib/placeholder-email";
import { z } from "zod";
import { writeEvent } from "./audit";

/**
 * Pace and caps for a site the user connects with their own account (Phase K, docs/naukri/TDD.md 4.8): a person browsing,
 * not a crawler. Read by the per-user ingest (K2) and the apply checks (K4).
 */
const sourceRulesSchema = z.object({
  searches_per_run: z.number().int().min(1),
  pages_per_search: z.number().int().min(1),
  details_per_run: z.number().int().min(0),
  seconds_between_pages: z.number().min(1),
  runs_per_day: z.number().int().min(1),
  max_applies_per_day: z.number().int().min(0),
  min_minutes_between_applies: z.number().min(0),
  pause_hours_after_challenge: z.number().min(1),
});
export type SourceRules = z.infer<typeof sourceRulesSchema>;

/**
 * Pace and caps for the shared reader of a job site (K14, docs/naukri/TDD.md 13.17): our own signed-out window reading
 * search buckets at a person's pace, never a crawl, never a user's account or address.
 */
const readerRulesSchema = z.object({
  buckets_per_run: z.number().int().min(1),
  pages_per_bucket: z.number().int().min(1),
  // A fresher search (the lowest experience band) may read this many pages instead (naukriBuckets.ts pagesFor).
  fresher_pages_per_bucket: z.number().int().min(1).optional(),
  details_per_bucket: z.number().int().min(0),
  seconds_between_pages: z.number().min(1),
  // A new proxy address after this many page reads (LinkedIn, 19 Dec: one address answered 429 after 15): the window is
  // closed and opened again under a new session name. Absent: one address for the whole window, as before.
  requests_per_address: z.number().int().min(1).optional(),
  // With requests_per_address: how many new addresses a refused read is tried on before the refusal stops the run.
  retries_per_read: z.number().int().min(0).max(5).default(1),
  max_pages_per_day: z.number().int().min(1),
  max_details_per_day: z.number().int().min(0),
  buckets_per_user: z.number().int().min(1),
  max_buckets: z.number().int().min(1),
  readers: z.number().int().min(1).max(8),
  pause_hours_after_challenge: z.number().min(1),
  company_every_hours: z.number().min(1),
  // K27: a company bucket reads this many pages (its cut is small), and the cuts of every company together stay under this.
  company_pages_per_bucket: z.number().int().min(1).default(1),
  max_company_buckets: z.number().int().min(0).default(0),
  company_no_match_days: z.number().min(1),
  every_hours: z.array(z.object({ users: z.number().int().min(1), hours: z.number().min(1) })).min(1),
});
export type ReaderRules = z.infer<typeof readerRulesSchema>;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const rulesSchema = z.object({
  require_user_approval: z.boolean(),
  allow_submit_on_real_sites: z.boolean(),
  test_profile_mock_only: z.boolean(),
  no_fabrication: z.boolean(),
  sensitive_keys_never_ai: z.array(z.string()),
  eeo_default: z.string(),
  min_match_score: z.number(),
  max_applications_per_day: z.number(),
  max_per_company_per_week: z.number().default(3),
  /** 18 Dec: a posting older than this is not shown or sent (Nitin: 297 of 858 sent to jobs 14+ days old, no replies). */
  max_job_age_days: z.number().default(21),
  max_in_flight_per_user: z.number().default(25),
  // Phase B (docs/payments/TDD.md 4.5): applications a day on the Free plan, when PRO_PLAN=1; Pro has no plan cap.
  free_applies_per_day: z.number().int().min(1).default(12),
  no_duplicate_role: z.boolean().default(true),
  max_ai_drafts_per_application: z.number(),
  max_attempts: z.number(),
  signed_in_sources: z.record(z.string(), sourceRulesSchema).default({}),
  shared_readers: z.record(z.string(), readerRulesSchema).default({}),
  // Phase Y, Y5 (docs/whatsapp/TDD.md 4.8): the pace of what WhatsApp sends on its own.
  // Y9 (TDD 4.15): drops are new jobs the moment they come in; the closed-window ones are a paid template, capped apart.
  whatsapp_drops_per_day: z.number().int().min(0).max(12).default(6),
  whatsapp_template_drops_per_day: z.number().int().min(0).max(12).default(2),
  whatsapp_messages_per_user_per_day: z.number().int().min(1).default(30),
  whatsapp_quiet_hours: z.tuple([hhmm, hhmm]).default(["23:00", "08:00"]),
  whatsapp_min_gap_minutes: z.number().int().min(0).default(30),
  whatsapp_ignored_before_backoff: z.number().int().min(1).default(3),
  // Y6 (docs/whatsapp/TDD.md 4.14): the conversational agent's model calls per user a day; past it, rules only.
  whatsapp_model_calls_per_user_per_day: z.number().int().min(0).default(60),
  /** Y14: Get started taps that make a user, all numbers, rolling 24 h; past it W12 and no user. */
  whatsapp_signups_per_day: z.number().int().min(0).default(200),
  /** Y14: free-form reminders per onboarding, inside the window only. */
  whatsapp_onboarding_reminders: z.number().int().min(0).default(1),
  // Y11 (docs/whatsapp-onboarding/TDD.md 4.7): sign-in codes sent on WhatsApp (each one a paid authentication message).
  phone_codes_per_number: z.object({ per15min: z.number().int().min(1), perDay: z.number().int().min(1) }).default({ per15min: 3, perDay: 6 }),
  phone_codes_per_ip_per_hour: z.number().int().min(1).default(20),
  phone_code_attempts: z.number().int().min(1).default(5),
  phone_signin_countries: z.array(z.string().regex(/^\d{1,4}$/)).default(["91"]),
  // D5a (docs/journey/TDD.md 4.8): a signed-out visitor's resume. Per address (hashed) an hour and a day, per guest, all
  // guests a day (the model-cost ceiling); the jobs judged for one guest; the guest's profile and answer saves an hour.
  guest_uploads_per_address_per_hour: z.number().int().min(1).default(5),
  guest_uploads_per_address_per_day: z.number().int().min(1).default(15),
  guest_uploads_per_guest: z.number().int().min(1).default(3),
  guest_uploads_per_day: z.number().int().min(0).default(1000),
  guest_fit_jobs: z.number().int().min(0).default(60),
  guest_profile_saves_per_guest: z.number().int().min(1).default(30),
});

export type Rules = z.infer<typeof rulesSchema>;

export type GovernanceStage = "swipe_right" | "start" | "submit";

export type GovernanceContext = {
  applicationId: string;
  profileExists?: boolean;
  score?: number | null;
  applicationsToday?: number;
  duplicateRole?: boolean;
  companyWeekCount?: number;
  inFlight?: number;
  /** Phase B: the user's plan at the swipe (PRO_PLAN on); Free past free_applies_per_day is refused. Left out, not checked. */
  plan?: "free" | "pro";
  isTest?: boolean;
  adapterSource?: string;
  /** Y10: the profile's email as the form will get it; empty or a placeholder blocks the start and the submit. Left out, not checked. */
  profileEmail?: string | null;
};

let cached: Rules | null = null;

export function loadRules(): Rules {
  if (cached) return cached;
  cached = rulesSchema.parse(rulesFile);
  return cached;
}

/** The pace and caps for one signed-in site, or null when the rules file has none (the site then never runs). */
export function sourceRules(site: string): SourceRules | null {
  return loadRules().signed_in_sources[site] ?? null;
}

/** The pace and caps for the shared reader of one site, or null when the rules file has none (the reader then never runs). */
export function readerRules(site: string): ReaderRules | null {
  return loadRules().shared_readers[site] ?? null;
}

/**
 * The WhatsApp pace (Phase Y, Y5; docs/whatsapp/TDD.md 4.8), named for the module that reads it: the most drops a day (a
 * user's own setting may only lower it), every outbound a day, the quiet hours in the user's zone ([start, end), local), the
 * gap between two proactive messages, and the drops in a row without a reply before drops stop. Y9: the drops a day sent as
 * the paid template (the window closed).
 */
export type WhatsAppPace = { dropsPerDay: number; templateDropsPerDay: number; messagesPerDay: number; quietHours: [string, string]; minGapMinutes: number; ignoredBeforeBackoff: number; modelCallsPerDay: number; signupsPerDay?: number; onboardingReminders?: number };

export function whatsappRules(): WhatsAppPace {
  const rules = loadRules();
  return {
    dropsPerDay: rules.whatsapp_drops_per_day,
    templateDropsPerDay: rules.whatsapp_template_drops_per_day,
    messagesPerDay: rules.whatsapp_messages_per_user_per_day,
    quietHours: rules.whatsapp_quiet_hours,
    minGapMinutes: rules.whatsapp_min_gap_minutes,
    ignoredBeforeBackoff: rules.whatsapp_ignored_before_backoff,
    modelCallsPerDay: rules.whatsapp_model_calls_per_user_per_day,
    signupsPerDay: rules.whatsapp_signups_per_day,
    onboardingReminders: rules.whatsapp_onboarding_reminders,
  };
}

/** Y11: the limits on WhatsApp sign-in codes (modules/whatsapp/phone-code.ts). */
export type PhoneCodeLimits = { per15min: number; perDay: number; perIpPerHour: number; attempts: number; countries: string[] };

export function phoneCodeRules(): PhoneCodeLimits {
  const rules = loadRules();
  return {
    per15min: rules.phone_codes_per_number.per15min,
    perDay: rules.phone_codes_per_number.perDay,
    perIpPerHour: rules.phone_codes_per_ip_per_hour,
    attempts: rules.phone_code_attempts,
    countries: rules.phone_signin_countries,
  };
}

/** D5a: the guest limits (modules/guest/limits.ts) and the jobs judged for one guest (worker guest-warm). */
export type GuestLimits = { perAddressPerHour: number; perAddressPerDay: number; perGuest: number; perDay: number; fitJobs: number; savesPerHour: number };

export function guestRules(): GuestLimits {
  const rules = loadRules();
  return {
    perAddressPerHour: rules.guest_uploads_per_address_per_hour,
    perAddressPerDay: rules.guest_uploads_per_address_per_day,
    perGuest: rules.guest_uploads_per_guest,
    perDay: rules.guest_uploads_per_day,
    fitJobs: rules.guest_fit_jobs,
    savesPerHour: rules.guest_profile_saves_per_guest,
  };
}

export async function check(stage: GovernanceStage, ctx: GovernanceContext) {
  const rules = loadRules();
  let ok = true;
  let rule: string = stage;
  let message = `${stage} passed`;

  if (stage === "swipe_right") {
    if (!ctx.profileExists) {
      ok = false;
      rule = "profile_required";
      message = "A profile is required before applying";
    } else if (rules.no_duplicate_role && ctx.duplicateRole) {
      ok = false;
      rule = "no_duplicate_role";
      message = "You already applied to this role";
    } else if ((ctx.companyWeekCount ?? 0) >= rules.max_per_company_per_week) {
      ok = false;
      rule = "max_per_company_per_week";
      message = `Already ${ctx.companyWeekCount} applications to this company in the last 7 days (limit ${rules.max_per_company_per_week})`;
    } else if ((ctx.inFlight ?? 0) >= rules.max_in_flight_per_user) {
      ok = false;
      rule = "max_in_flight";
      message = `${ctx.inFlight} applications are already running or waiting in line (limit ${rules.max_in_flight_per_user})`;
    } else if (ctx.score != null && ctx.score < rules.min_match_score) {
      ok = false;
      rule = "min_match_score";
      message = `Match score ${ctx.score} is below ${rules.min_match_score}`;
    } else if ((ctx.applicationsToday ?? 0) >= rules.max_applications_per_day) {
      ok = false;
      rule = "max_applications_per_day";
      message = `Daily cap of ${rules.max_applications_per_day} reached`;
    } else if (ctx.plan === "free" && (ctx.applicationsToday ?? 0) >= rules.free_applies_per_day) {
      // swipeRight refuses this before anything is recorded (TDD 4.5); this is the second line, for any other caller.
      ok = false;
      rule = "free_plan_daily_limit";
      message = `The Free plan sends ${rules.free_applies_per_day} applications a day`;
    } else if (ctx.plan) {
      message = `${stage} passed (${ctx.plan})`;
    }
  }

  // Y10 (docs/whatsapp-onboarding/TDD.md 4.3): a phone-made user's account email is a placeholder; a form never gets it,
  // nor an empty one. Onboarding makes this impossible; the rule makes sure.
  if ((stage === "start" || stage === "submit") && ctx.profileEmail !== undefined && !realEmail(ctx.profileEmail)) {
    ok = false;
    rule = "profile_email_missing";
    message = "The profile has no email for the form yet";
  } else if (stage === "submit") {
    if (rules.test_profile_mock_only && ctx.isTest && ctx.adapterSource !== "mock") {
      ok = false;
      rule = "test_profile_mock_only";
      message = "Test profiles can only submit on the mock form";
    } else if (!rules.allow_submit_on_real_sites && ctx.adapterSource !== "mock") {
      ok = false;
      rule = "allow_submit_on_real_sites";
      message = "Submitting on real sites is turned off";
    }
  }

  await writeEvent(ctx.applicationId, ok ? "rule_check" : "block", message, rule);
  return { ok, rule: ok ? undefined : rule, message };
}
