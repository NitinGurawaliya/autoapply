import { db } from "@/lib/db";
import { enqueueWhatsAppInbound, enqueueWhatsAppSend } from "@/lib/queue";
import { phoneCodeRules, whatsappRules } from "@/modules/governance";
import { rateLimit } from "@/lib/rate-limit";
import { createClient } from "./client";
import { chatUrl, createLinkCode as createLinkCodeWith, unlink as unlinkWith } from "./link";
import { changeSettings, type SettingsPatch } from "./schedule";
import { appBase, maskPhone, phoneKey, whatsappEnabled } from "./state";
import { addNumber, changeNumber, createPhoneUser as createPhoneUserWith, deletePhoneUser as deletePhoneUserWith, normalizedHolder, numberIsAccount as numberIsAccountWith, phoneUserIsTest as phoneUserIsTestWith, type NewPhoneUser } from "./identity";
import { changeNumberWithCode, issueChatLink, issueCode, linkNumberWithCode, spendChatLink, userForPhone, verifyCode, type IssueResult, type PhoneCodeDeps, type PhoneCodePurpose } from "./phone-code";
import { prismaAddNumberDeps, prismaChangeNumberDeps, prismaIdentityStore, prismaPhoneCodeStore, prismaStore } from "./store";
import { processWebhook } from "./webhook";

/**
 * Phase Y (docs/whatsapp/TDD.md 4.12): the module's public face, bound to Postgres. Web routes call `receiveWebhook`,
 * `createLinkCode`, `unlink`, `updateSettings` and `linkStatus`; the worker calls `pruneStrangerMessages` and, from
 * `./worker` (which reaches the apply lifecycle, so the web never imports it), the conversation and the nudge. The web
 * never calls the Graph API (the worker's client does). Never import `@/modules/apply` from here.
 */
export { whatsappEnabled, whatsappOnboardingEnabled, maskPhone } from "./state";
/** The business number's wa.me link (null until WHATSAPP_NUMBER_E164 is set). */
export { chatUrl as businessChatUrl } from "./link";
export { verifyChallenge, verifySignature, parseEvents } from "./webhook";
export type { InboundMessage } from "./webhook";
export { classifyError, WhatsAppSendError } from "./client";

export const whatsappClient = createClient({ store: prismaStore });

/** POST /api/whatsapp/webhook: stores what arrived, enqueues each new message; 200 or 403. */
export function receiveWebhook(rawBody: string, signature: string | null) {
  return processWebhook(rawBody, signature, {
    store: prismaStore,
    enqueue: (message) => enqueueWhatsAppInbound({ ...message }, phoneKey(message.from)),
    // Y17: the dots from the webhook where the web has the token (else the worker's own markRead is the first).
    ...(process.env.WHATSAPP_ACCESS_TOKEN ? { markRead: (wamid: string, options: { typing: boolean }) => whatsappClient.markRead(wamid, options) } : {}),
    warn: (what) => console.warn(`whatsapp webhook: ${what}`),
  });
}

export const pruneStrangerMessages = () => prismaStore.pruneStrangerMessages(new Date());

/** Ends after which the chat may have something to say (outbox.ts resultText decides; `queued` is a handoff to a person or nothing). */
const RESULT_STATUSES = new Set(["submitted", "failed", "blocked", "cancelled", "queued"]);

/** The application's owner when they are linked and have not stopped; null otherwise (the switch off included). */
async function linkedOwner(applicationId: string): Promise<{ userId: string; status: string } | null> {
  if (!whatsappEnabled()) return null;
  const application = await db.application.findUnique({ where: { id: applicationId }, select: { userId: true, status: true } });
  if (!application) return null;
  const link = await prismaStore.findLinkByUser(application.userId);
  return link && !link.optedOutAt ? application : null;
}

/**
 * Y4 (TDD 4.1 item 9, 4.7 item 1): the runner paused on this application (answers or a code). For a linked user who has
 * not stopped, one `whatsapp-send` job; the worker sends the question or the template. Never throws: WhatsApp must never
 * affect the run (lib/notify.ts calls this beside push and email).
 */
export async function notifyNeedsInput(applicationId: string): Promise<boolean> {
  try {
    const owner = await linkedOwner(applicationId);
    if (!owner) return false;
    return Boolean(await enqueueWhatsAppSend({ userId: owner.userId, message: { type: "question", applicationId } }));
  } catch {
    console.warn("whatsapp notify: question not queued");
    return false;
  }
}

/** Y4 (TDD 4.7 item 3): a run of this application ended. The worker decides what, if anything, the chat says. Never throws. */
export async function notifyResult(applicationId: string): Promise<boolean> {
  try {
    const owner = await linkedOwner(applicationId);
    if (!owner || !RESULT_STATUSES.has(owner.status)) return false;
    return Boolean(await enqueueWhatsAppSend({ userId: owner.userId, message: { type: "result", applicationId } }));
  } catch {
    console.warn("whatsapp notify: result not queued");
    return false;
  }
}

/** POST /api/whatsapp/link. */
export const createLinkCode = (userId: string) => createLinkCodeWith(userId, prismaStore);

/** DELETE /api/whatsapp/link: the row, and with it the number, is gone at once. */
export const unlink = (userId: string) => unlinkWith(userId, prismaStore);

/** PATCH /api/whatsapp/settings: the morning time, the zone, the drops a day (0 to the rule) and the pause ("ok", "no_link" or "invalid"). */
export const updateSettings = (userId: string, patch: SettingsPatch) => changeSettings(userId, patch, prismaStore, whatsappRules());

/**
 * Y5: account delete (modules/account deleteAccount). The link cascades with the user, but WhatsAppMessage and
 * WhatsAppLinkCode carry the user id without a foreign key, so they are deleted here, with the link, in one transaction.
 */
export const forgetWhatsApp = (userId: string) => prismaStore.forgetUser(userId);

/** Y10: a user made from a phone number (identity.ts), and whether a phone-made user is a test user (WHATSAPP_TEST_NUMBERS). */
export const createPhoneUser = (input: NewPhoneUser) => createPhoneUserWith(input, prismaIdentityStore);
export const phoneUserIsTest = (userId: string) => phoneUserIsTestWith(userId, prismaIdentityStore);
export const deletePhoneUser = (userId: string) => deletePhoneUserWith(userId, prismaIdentityStore);

/**
 * Y11 (docs/whatsapp-onboarding/TDD.md 4.5 S2): signing in with the number. Off unless PHONE_SIGNIN=1 (and WhatsApp on).
 * The code goes out from the web route itself, one Graph call through this module's client (the only reader of the
 * token): a queue would make the person wait for the worker, and no worker would mean nobody can sign in.
 */
export function phoneSignInEnabled() {
  return whatsappEnabled() && process.env.PHONE_SIGNIN === "1";
}

function phoneCodeDeps(): PhoneCodeDeps {
  const template = process.env.WHATSAPP_CODE_TEMPLATE || "swipeapply_code";
  const language = process.env.WHATSAPP_CODE_TEMPLATE_LANG || "en";
  return {
    store: prismaPhoneCodeStore,
    rules: phoneCodeRules(),
    secret: process.env.PHONE_CODE_SECRET || undefined,
    send: async (phone, code) => {
      await whatsappClient.sendCodeTemplate({ to: phone, userId: null }, template, code, language);
    },
    allow: (key, max, windowSeconds) => rateLimit(key, max, windowSeconds),
  };
}

export const sendPhoneCode = (purpose: PhoneCodePurpose, phone: string, context: { userId?: string | null; ip?: string | null }) => issueCode(purpose, phone, context, phoneCodeDeps());
export const checkPhoneCode = (purpose: PhoneCodePurpose, phone: string, code: string) => verifyCode(purpose, phone, code, phoneCodeDeps());
/** The user a verified sign-in code is for: the number's user, or a new phone_web user. */
export const userForVerifiedPhone = (phone: string) => userForPhone(phone, { findLinkByPhone: (number) => prismaStore.findLinkByPhone(number), createPhoneUser });
/** `app` in the chat: the one-time sign-in link's URL, or null when sign-in by number is off. */
export async function chatSignInUrl(userId: string, phone: string): Promise<string | null> {
  if (!phoneSignInEnabled()) return null;
  const token = await issueChatLink(userId, phone, phoneCodeDeps());
  return token ? `${appBase()}/sign-in?link=${token}` : null;
}
export const spendChatSignInLink = (token: string) => spendChatLink(token, phoneCodeDeps());

/**
 * Y12 (TDD 4.5 S4): a signed-in user adds their number. No paid code goes to a number another account holds; the code
 * (purpose `link`) carries the user's id, so it links only to them; the number then signs in to the same account.
 */
export async function sendLinkCode(userId: string, phone: string, ip: string | null): Promise<IssueResult | { ok: false; error: "number_in_use" }> {
  const holder = await normalizedHolder(phone, (number) => prismaStore.findLinkByPhone(number));
  if (holder && holder.userId !== userId) return { ok: false, error: "number_in_use" };
  return issueCode("link", phone, { userId, ip }, phoneCodeDeps());
}
/** Y16: Change number's code, to the new number (purpose change). Refused before sending: no number yet (no_link), or another account's (number_in_use). */
export async function sendChangeCode(userId: string, phone: string, ip: string | null): Promise<IssueResult | { ok: false; error: "number_in_use" | "no_link" }> {
  if (!(await prismaChangeNumberDeps.findLinkByUser(userId))) return { ok: false, error: "no_link" };
  const holder = await normalizedHolder(phone, (number) => prismaStore.findLinkByPhone(number));
  if (holder && holder.userId !== userId) return { ok: false, error: "number_in_use" };
  return issueCode("change", phone, { userId, ip }, phoneCodeDeps());
}
export const verifyChangeCode = (userId: string, phone: string, code: string) =>
  changeNumberWithCode(userId, phone, code, { verify: (number, typed) => verifyCode("change", number, typed, phoneCodeDeps()), change: (owner, number) => changeNumber(owner, number, prismaChangeNumberDeps) });
export const verifyLinkCode = (userId: string, phone: string, code: string) =>
  linkNumberWithCode(userId, phone, code, { verify: (number, typed) => verifyCode("link", number, typed, phoneCodeDeps()), addNumber: (owner, number) => addNumber(owner, number, prismaAddNumberDeps) });
/** Whether the user signs in with their number, so the card offers no Unlink (409 `number_is_account`). */
export const numberIsAccount = (userId: string) => numberIsAccountWith(userId, prismaIdentityStore);

export type LinkStatus = {
  linked: boolean;
  phoneMasked: string | null;
  morningAt: string | null;
  dropsPerDay: number | null;
  timezone: string | null;
  pausedUntil: string | null;
  optedOut: boolean;
  /** The business number's chat, for "Open WhatsApp" once linked or stopped; null until WHATSAPP_NUMBER_E164 is set. */
  chatUrl: string | null;
  /** Y12: the user signs in with this number, so the card offers Stop messages, never Unlink. */
  numberIsAccount: boolean;
  /** Y12: sign-in by number is on, so an unlinked card offers "Add your WhatsApp number" (/add-number). */
  addWithCode: boolean;
};

/** GET /api/whatsapp/link and the Account page: what the card shows. The number leaves here masked. */
export async function linkStatus(userId: string): Promise<LinkStatus> {
  const link = await prismaStore.findLinkByUser(userId);
  const addWithCode = phoneSignInEnabled();
  if (!link) return { linked: false, phoneMasked: null, morningAt: null, dropsPerDay: null, timezone: null, pausedUntil: null, optedOut: false, chatUrl: chatUrl(), numberIsAccount: false, addWithCode };
  const paused = link.pausedUntil && link.pausedUntil.getTime() > Date.now() ? link.pausedUntil.toISOString() : null;
  return {
    linked: true,
    phoneMasked: maskPhone(link.phone),
    morningAt: link.morningAt,
    dropsPerDay: link.dropsPerDay,
    timezone: link.timezone,
    pausedUntil: paused,
    optedOut: link.optedOutAt !== null,
    chatUrl: chatUrl(),
    numberIsAccount: await numberIsAccount(userId),
    addWithCode,
  };
}
