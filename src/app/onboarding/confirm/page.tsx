import { getCurrentUser, signIn } from "@/lib/auth";
import { googleMoveOpen } from "@/lib/google-move";
import { db } from "@/lib/db";
import { currentGuest, guestOnboardingEnabled, setClaimIntentCookie } from "@/lib/guest";
import { getAll } from "@/modules/answers";
import { CITIZENSHIP_KEY, CITIZENSHIP_QUESTION } from "@/modules/apply/abroad";
import { ACKNOWLEDGEMENT_KEY, ACKNOWLEDGEMENT_QUESTION } from "@/modules/apply/acknowledgement";
import { ADJACENT_TRACKS, feedTracks, TRACK_LABELS, TRACKS, tracksOf } from "@/modules/jobs";
import { profileSchema } from "@/modules/profile";
import { redirect } from "next/navigation";
import { Screen } from "@/components/patterns/layout";
import { ShareJobStrip } from "@/components/patterns/share-job-strip";
import { intentJob } from "@/modules/share";
import { ConfirmForm, type ApplyAnswers, type ConfirmFormProps } from "./confirm-form";
import { GuestFlow } from "./guest-flow";

/**
 * What onboarding saves with the profile (Phase S, docs/onboarding/TDD.md 3). Moving abroad and sponsorship are no longer
 * asked up front: the agent asks them on the form of a job abroad that needs them (modules/apply/abroad.ts).
 */
const ONBOARDING_KEYS = ["current_ctc", "expected_ctc", "notice_period", "employment_type", "preferred_location", CITIZENSHIP_KEY, ACKNOWLEDGEMENT_KEY];

export default async function ConfirmPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const user = await getCurrentUser();
  // D5 (docs/journey/TDD.md 4.5): signed out, the guest's cookie finds its resume; none (or deleted after its day) goes
  // back to the upload, which says so.
  const guest = !user && guestOnboardingEnabled() ? await currentGuest() : null;
  if (!user && !guest) redirect(guestOnboardingEnabled() ? "/onboarding/resume" : "/sign-in");
  const userId = user?.id ?? guest!.userId;
  const row = await db.profile.findUnique({ where: { userId } });
  if (!row) redirect("/onboarding/resume");

  const parsed = profileSchema.parse({
    fullName: row.fullName,
    email: row.email,
    phone: row.phone,
    city: row.city,
    country: row.country,
    linkedin: row.linkedin,
    github: row.github,
    portfolio: row.portfolio,
    yearsExperience: row.yearsExperience,
    currentTitle: row.currentTitle,
    currentCompany: row.currentCompany,
    skills: row.skills,
    experience: row.experience,
    education: row.education,
  });
  // Saved answers are not on this page (2 Nov, owner: a replaced resume showed hundreds of them, and saving them all back
  // failed past 60). Someone who already answered the onboarding questions goes straight to the feed.
  const saved = new Map((await getAll(userId)).filter((answer) => answer.answer.trim()).map((answer) => [answer.key, answer.answer.trim()]));
  // The few answers every form needs, on this screen when any is missing (a new user); pre-filled where the resume or a
  // default settles them, shown so the user confirms them. Under a year of experience: no current pay, free to join now.
  const fresher = (row.yearsExperience ?? 0) < 1;
  const country = row.country?.trim() || "India";
  const answers: ApplyAnswers = {
    // A guest is asked notice and pay in the sign-in sheet instead, at the first swipe (TDD 4.6).
    show: !guest && !ONBOARDING_KEYS.every((key) => saved.has(key)),
    current_ctc: saved.get("current_ctc") ?? (fresher ? "0" : ""),
    expected_ctc: saved.get("expected_ctc") ?? "",
    notice_period: saved.get("notice_period") ?? (fresher ? "0" : ""),
    employment_type: saved.get("employment_type") ?? "Full-time",
    preferred_location: saved.get("preferred_location") ?? (/^india$/i.test(country) ? "India" : "Other"),
    citizenship: saved.get(CITIZENSHIP_KEY) ?? country,
    accept_acknowledgements: saved.get(ACKNOWLEDGEMENT_KEY) ?? "Yes",
    citizenshipQuestion: CITIZENSHIP_QUESTION,
    acknowledgementKey: ACKNOWLEDGEMENT_KEY,
    acknowledgementQuestion: ACKNOWLEDGEMENT_QUESTION,
  };

  // Arrived from a share link's Apply (Phase U4): the job stays in view, and Save goes back to it instead of the feed.
  const job = await intentJob();
  const view = (await searchParams).view;

  const formProps: ConfirmFormProps = {
    next: job && !guest ? { href: job.path } : undefined,
    answers,
    trackOptions: TRACKS.map((id) => ({ id, label: TRACK_LABELS[id] })),
    // What the resume suggests today, offered when it differs from the saved fields (Phase N1).
    suggestedTracks: tracksOf({ ...row, tracks: [] }),
    // What "Also show nearby fields" adds to each field: its adjacent tracks the feed does not already show.
    nearbyTracks: Object.fromEntries(TRACKS.map((id) => [id, ADJACENT_TRACKS[id].filter((track) => !feedTracks([id])?.includes(track))])),
    initial: {
      fullName: parsed.fullName,
      email: parsed.email,
      phone: parsed.phone ?? "",
      city: parsed.city ?? "",
      country: parsed.country ?? "",
      linkedin: parsed.linkedin ?? "",
      github: parsed.github ?? "",
      portfolio: parsed.portfolio ?? "",
      yearsExperience: parsed.yearsExperience == null ? "" : String(parsed.yearsExperience),
      currentTitle: parsed.currentTitle ?? "",
      currentCompany: parsed.currentCompany ?? "",
      skills: parsed.skills.join(", "),
      experience: parsed.experience,
      education: parsed.education,
      tracks: tracksOf(row),
      showNearby: row.showNearby,
      avoid: row.avoid,
    },
  };

  return (
    <Screen>
      {job ? <ShareJobStrip company={job.company} logoUrl={job.logoUrl} title={job.title} /> : null}
      {guest ? (
        <GuestFlow
          matchesFirst={view === "matches"}
          answers={{ notice_period: saved.get("notice_period") ?? "", expected_ctc: saved.get("expected_ctc") ?? "" }}
          formProps={formProps}
          // TDD 4.6 step 5: while the move is open, Google with the guest cookie kept; the flow's redirect claims the guest.
          googleSignIn={
            googleMoveOpen()
              ? async () => {
                  "use server";
                  // The claim intent is bound to this one OAuth flow: a cookie, and the same value in the flow's own
                  // redirect, where the claim happens (api/guest/claim). A cancelled flow never gets there.
                  // Someone already signed in never gets a claim intent: the claim follows a fresh Google sign-in only.
                  const current = (await getCurrentUser()) ? null : await currentGuest();
                  const intent = current ? await setClaimIntentCookie(current) : null;
                  await signIn("google", { redirectTo: intent ? `/api/guest/claim?c=${encodeURIComponent(intent)}` : "/add-number" });
                }
              : null
          }
        />
      ) : (
        <ConfirmForm {...formProps} />
      )}
    </Screen>
  );
}
