import { z } from "zod";
import { onboardCopy as say } from "./copy";
import { formatLpa, parseCtc } from "./onboard-parse";

/**
 * Y19 (docs/whatsapp-onboarding/TDD.md 4.14.4): the preferences form, a WhatsApp Flow with no endpoint of ours. The Flow
 * JSON is made here (scripts/whatsapp-flows.ts uploads it); the one value filled in per user, the home country, goes in the
 * message (`flow_action_payload.data`). The answer comes back as one `nfm_reply` whose `response_json` is read here with
 * Zod: a field that is missing or makes no sense is left out, so the chat asks that step as before.
 */

export const PREFS_SCREEN = "PREFS";
/** Put in the message and echoed in the answer: the reply carries no Flow id, so this says which form it is. */
export const PREFS_TOKEN = "swipeapply_prefs_v1";

const NOTICE = [
  { id: "d0", title: "Immediately", days: "0" },
  { id: "d15", title: "15 days", days: "15" },
  { id: "d30", title: "30 days", days: "30" },
  { id: "d60", title: "60 days", days: "60" },
  { id: "d90", title: "90 days", days: "90" },
  { id: "more", title: "More than 90 days", days: null },
] as const;

/** The same values the button step saves (onboard.ts LOCATION_OF). */
const LOCATIONS = [
  { id: "india", title: "India", value: "India" },
  { id: "india_us", title: "India + US", value: "India,US" },
  { id: "anywhere", title: "Anywhere", value: "India,US,Other" },
] as const;

const COUNTRIES = ["India", "United States", "United Kingdom", "Canada", "Australia", "Germany", "Singapore", "United Arab Emirates"] as const;
const countryId = (name: string) => name.toLowerCase().replace(/[^a-z]+/g, "_");
const OTHER_COUNTRY = "other";

/** The home country's option id, for the form's citizenship init value; a country not in the list starts on India. */
export function homeCountryId(home: string | null) {
  const found = COUNTRIES.find((name) => name.toLowerCase() === (home ?? "").trim().toLowerCase() || (name === "India" && !home?.trim()));
  return found ? countryId(found) : countryId("India");
}

/** The Flow JSON (version 7.3, one terminal screen, no Form, no endpoint). */
export function prefsFlowJson() {
  const options = (rows: ReadonlyArray<{ id: string; title: string }>) => rows.map(({ id, title }) => ({ id, title }));
  return {
    version: "7.3",
    screens: [
      {
        id: PREFS_SCREEN,
        title: "Your preferences",
        terminal: true,
        success: true,
        data: { home: { type: "string", __example__: "india" } },
        layout: {
          type: "SingleColumnLayout",
          children: [
            { type: "TextSubheading", text: "Step 2 of 3. These go only on forms that ask." },
            { type: "Dropdown", name: "notice", label: "Notice period", required: true, "data-source": options(NOTICE) },
            { type: "TextInput", name: "current_ctc", label: "Current CTC (LPA)", "input-type": "number", required: true, "helper-text": "Yearly, in lakhs. 0 if you're a fresher." },
            { type: "TextInput", name: "expected_ctc", label: "Expected CTC (LPA)", "input-type": "number", required: true, "helper-text": "Yearly, in lakhs." },
            { type: "RadioButtonsGroup", name: "location", label: "Where do you want to work?", required: true, "data-source": options(LOCATIONS), "init-value": "india" },
            { type: "Dropdown", name: "citizenship", label: "Citizenship", required: true, "data-source": [...COUNTRIES.map((name) => ({ id: countryId(name), title: name })), { id: OTHER_COUNTRY, title: "Another country" }], "init-value": "${data.home}" },
            { type: "TextBody", text: say.acknowledgements },
            { type: "RadioButtonsGroup", name: "acks", label: "Accept these for you?", required: true, "data-source": [{ id: "yes", title: say.ackYes.title }, { id: "no", title: say.ackNo.title }] },
            {
              type: "Footer",
              label: "Done",
              "on-click-action": {
                name: "complete",
                payload: { notice: "${form.notice}", current_ctc: "${form.current_ctc}", expected_ctc: "${form.expected_ctc}", location: "${form.location}", citizenship: "${form.citizenship}", acks: "${form.acks}" },
              },
            },
          ],
        },
      },
    ],
  };
}

/** The answers a submitted form gives, by the onboarding step's key; only the ones that make sense. */
export type PrefsAnswers = Partial<Record<"notice_period" | "current_ctc" | "expected_ctc" | "preferred_location" | "citizenship" | "accept_acknowledgements", string>>;

const reply = z.object({
  flow_token: z.string().optional(),
  notice: z.string().optional(),
  current_ctc: z.union([z.string(), z.number()]).optional(),
  expected_ctc: z.union([z.string(), z.number()]).optional(),
  location: z.string().optional(),
  citizenship: z.string().optional(),
  acks: z.string().optional(),
});

/** Reads `nfm_reply.response_json`; null when it is not our preferences form or not JSON. */
export function parsePrefsReply(responseJson: string | undefined): PrefsAnswers | null {
  let raw: unknown;
  try {
    raw = JSON.parse(responseJson ?? "");
  } catch {
    return null;
  }
  const parsed = reply.safeParse(raw);
  if (!parsed.success || parsed.data.flow_token !== PREFS_TOKEN) return null;
  const form = parsed.data;
  const out: PrefsAnswers = {};
  const days = NOTICE.find((row) => row.id === form.notice)?.days;
  if (days) out.notice_period = days;
  const current = form.current_ctc === undefined ? null : parseCtc(String(form.current_ctc));
  if (current !== null && current >= 0) out.current_ctc = current === 0 ? "0" : formatLpa(current);
  const expected = form.expected_ctc === undefined ? null : parseCtc(String(form.expected_ctc));
  if (expected !== null && expected > 0) out.expected_ctc = formatLpa(expected);
  const location = LOCATIONS.find((row) => row.id === form.location)?.value;
  if (location) out.preferred_location = location;
  const country = COUNTRIES.find((name) => countryId(name) === form.citizenship);
  if (country) out.citizenship = country;
  if (form.acks === "yes") out.accept_acknowledgements = "Yes";
  if (form.acks === "no") out.accept_acknowledgements = "No";
  return out;
}
