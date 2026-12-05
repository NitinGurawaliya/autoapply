import { db } from "@/lib/db";
import { enqueueWhatsAppInbound, enqueueWhatsAppSend } from "@/lib/queue";
import { whatsappRules } from "@/modules/governance";
import { createClient } from "./client";
import { chatUrl, createLinkCode as createLinkCodeWith, unlink as unlinkWith } from "./link";
import { changeSettings, type SettingsPatch } from "./schedule";
import { maskPhone, phoneKey, whatsappEnabled } from "./state";
import { createPhoneUser as createPhoneUserWith, deletePhoneUser as deletePhoneUserWith, phoneUserIsTest as phoneUserIsTestWith, type NewPhoneUser } from "./identity";
import { prismaIdentityStore, prismaStore } from "./store";
import { processWebhook } from "./webhook";

/**
 * Phase Y (docs/whatsapp/TDD.md 4.12): the module's public face, bound to Postgres. Web routes call `receiveWebhook`,
 * `createLinkCode`, `unlink`, `updateSettings` and `linkStatus`; the worker calls `pruneStrangerMessages` and, from
 * `./worker` (which reaches the apply lifecycle, so the web never imports it), the conversation and the nudge. The web
 * never calls the Graph API (the worker's client does). Never import `@/modules/apply` from here.
 */
export { whatsappEnabled, maskPhone } from "./state";
export { verifyChallenge, verifySignature, parseEvents } from "./webhook";
export type { InboundMessage } from "./webhook";
export { classifyError, WhatsAppSendError } from "./client";

export const whatsappClient = createClient({ store: prismaStore });

/** POST /api/whatsapp/webhook: stores what arrived, enqueues each new message; 200 or 403. */
export function receiveWebhook(rawBody: string, signature: string | null) {
  return processWebhook(rawBody, signature, {
    store: prismaStore,
    enqueue: (message) => enqueueWhatsAppInbound({ ...message }, phoneKey(message.from)),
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
};

/** GET /api/whatsapp/link and the Account page: what the card shows. The number leaves here masked. */
export async function linkStatus(userId: string): Promise<LinkStatus> {
  const link = await prismaStore.findLinkByUser(userId);
  if (!link) return { linked: false, phoneMasked: null, morningAt: null, dropsPerDay: null, timezone: null, pausedUntil: null, optedOut: false, chatUrl: chatUrl() };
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
  };
}
