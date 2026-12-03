import { appBase } from "./state";

/**
 * Phase Y: every string the agent writes on WhatsApp, one place (docs/whatsapp/TDD.md 4.12). The lines are taken from
 * design/whatsapp.html (Y1, branch claude/quirky-visvesvaraya-9c78d3), whose words the owner is still to approve; Y3 to Y5
 * add theirs here. No emoji; WhatsApp's own `*bold*` for what matters. No resume text, email or phone in any line.
 */

/** The template Meta approves for the morning message (Y1 page, template 1): body "Good morning. {{1}} jobs fit you today, {{2}} ready now." and one quick reply, "Show me". */
export const MORNING_TEMPLATE = "swipeapply_morning";

export const copy = {
  /** After "Join <code>" is accepted (Y1 page, chat, "Linked."). */
  linked: (morningAt: string) => `Linked. I'll message you at ${morningAt} with the day's jobs; write *jobs* any time.\nWrite *stop* to stop.`,
  /** One reply to a number nobody linked, once a day, nothing more (TDD 4.5 item 4; Y1 page, "A stranger's number"). */
  stranger: () => `This is SwipeApply's agent. Link your account from the app: ${appBase()}/account`,
  /** A "Join <code>" that was refused. Not on the Y1 page: new in Y2, for the owner's eye with the rest. */
  codeRefused: () => `That code didn't work. A code lasts 15 minutes and works once. Make a new one in the app: ${appBase()}/account`,

  /** The morning message sent free-form while the 24-hour window is open (the template's body with the same two numbers). Y1 page, "Today". */
  digest: (total: number, ready: number) => `Good morning. ${total} jobs fit you today, ${ready} ready now.`,
  /** The tap on the digest's button; the template's quick reply and the free-form button carry the same id. */
  showMe: { id: "show_me", title: "Show me" },
  /** Apply took (Y1 page, chat, 08:42). */
  applying: (company: string) => `Applying to *${company}*. I'll tell you when it's sent or if I need anything.`,
  /** The end of the deck (Y1 page, "End of the set"). */
  endOfSet: (morningAt: string) => `That's today's set. Tomorrow at ${morningAt}.`,
  /** "Apply to all" refused (Y1 page, "Apply to all"). */
  applyAll: () => "Each one is a real application. Apply on this one?",
  /** A rule stopped Apply: the app's own words, headline then next step (Y1 page, "Apply, a rule stops it"; lib/explain.ts). */
  blocked: (headline: string, next: string | null) => (next ? `${headline}. ${next}` : `${headline}.`),
  /** Unknown text with no deck open (Y1 page, "Unknown text"). */
  unknown: () => `I can show you jobs (write *jobs*), tell you how it's going (*status*), or pause. More in the app: ${appBase()}/feed`,
  /** New in Y3, not on the Y1 page: there is no set today yet (or the day's jobs are not ready). */
  noSet: () => "I don't have today's jobs ready yet. Write *jobs* again in a little while.",
  /** New in Y3, not on the Y1 page: the queue was full or the apply could not be started; the card stays. */
  tryAgain: () => "I couldn't start that one just now. Try Apply again in a minute.",
};
