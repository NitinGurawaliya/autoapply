import { placeholderEmail } from "@/lib/placeholder-email";
import { normalizePhone, testNumbers } from "./state";

/**
 * Y10 (docs/whatsapp-onboarding/TDD.md 4.3, 4.5 S1 and S2, 4.8): the phone number is the account. A person who taps
 * Get started in the chat, or verifies a WhatsApp code on the web for a number we don't know, gets a User with a
 * placeholder email and the WhatsAppLink that holds the number. The number lives only in that link (never logged).
 * Dependencies come in (an IdentityStore), so the rules are tested against the database and offline alike.
 */

export type LinkSource = "chat" | "phone_code";

export type NewPhoneUser = {
  phone: string;
  /** The WhatsApp profile name (chat) or null (web); the user changes it on the web. */
  name: string | null;
  source: LinkSource;
  now?: Date;
};

export type CreatePhoneUserResult = { ok: true; userId: string } | { ok: false; reason: "invalid_number" | "number_in_use" };

export interface IdentityStore {
  /** One transaction: the User and its link. False when the number is already linked (the unique phone). */
  createUserWithLink(row: { email: string; name: string | null; createdVia: "whatsapp" | "phone_web"; phone: string; source: LinkSource; consentAt: Date; lastInboundAt: Date | null }): Promise<{ userId: string } | null>;
  /** How the user was made, the linked number and how it was linked, or null when there is no such user. */
  findIdentity(userId: string): Promise<{ createdVia: string; phone: string | null; linkSource?: string | null } | null>;
  /** The account delete (every row of the user, its stored files). */
  deleteUser(userId: string): Promise<void>;
}

export async function createPhoneUser(input: NewPhoneUser, store: IdentityStore): Promise<CreatePhoneUserResult> {
  const phone = normalizePhone(input.phone);
  if (!phone) return { ok: false, reason: "invalid_number" };
  const now = input.now ?? new Date();
  const created = await store.createUserWithLink({
    email: placeholderEmail(),
    name: input.name?.trim().slice(0, 120) || null,
    createdVia: input.source === "chat" ? "whatsapp" : "phone_web",
    phone,
    source: input.source,
    consentAt: now,
    // The chat user wrote to us, so the 24-hour window is open; a web code opens none.
    lastInboundAt: input.source === "chat" ? now : null,
  });
  return created ? { ok: true, userId: created.userId } : { ok: false, reason: "number_in_use" };
}

/**
 * A phone-made user whose number is in WHATSAPP_TEST_NUMBERS is a test user: its profile is made with isTest, so its
 * applies run only against the mock forms (CLAUDE.md). A Google user is never made a test user by its number.
 */
export async function phoneUserIsTest(userId: string, store: IdentityStore): Promise<boolean> {
  const identity = await store.findIdentity(userId);
  if (!identity || identity.createdVia === "google" || !identity.phone) return false;
  return testNumbers().includes(identity.phone);
}

/** The test reset (`reset` from a test number, TDD 4.8): deletes a phone-made user only. */
export async function deletePhoneUser(userId: string, store: IdentityStore): Promise<"deleted" | "not_phone_user" | "no_user"> {
  const identity = await store.findIdentity(userId);
  if (!identity) return "no_user";
  if (identity.createdVia === "google") return "not_phone_user";
  await store.deleteUser(userId);
  return "deleted";
}

/**
 * Y12 (TDD 4.5 S4): who signs in with their number, and so can't unlink it (`DELETE /api/whatsapp/link` answers 409
 * `number_is_account`): a phone-made user, and a Google user who added the number with a code. A Google user linked by
 * Join (Y2) can still unlink during the move; Y16 makes it everyone.
 */
export async function numberIsAccount(userId: string, store: IdentityStore): Promise<boolean> {
  const identity = await store.findIdentity(userId);
  if (!identity?.phone) return false;
  return identity.createdVia !== "google" || identity.linkSource === "phone_code";
}

export type AddNumberDeps = {
  findLinkByPhone: (phone: string) => Promise<{ userId: string } | null>;
  /** null when there is no such user (Store.userIsTest). */
  userIsTest: (userId: string) => Promise<boolean | null>;
  /** Links the number to the user (source phone_code, consentAt, no window); false when another user took it meanwhile. */
  addLink: (userId: string, phone: string, now: Date) => Promise<boolean>;
};

export type AddNumberResult = { ok: true; phone: string } | { ok: false; reason: "invalid_number" | "number_in_use" | "test_number" | "no_user" };

/** Y16 (TDD 4.5 S6): Change number's reads and its one write. */
export type ChangeNumberDeps = Pick<AddNumberDeps, "findLinkByPhone" | "userIsTest"> & {
  findLinkByUser: (userId: string) => Promise<{ phone: string } | null>;
  /** The link's number replaced: no window opened, the old number's conversation dropped, settings and consent kept. False when another user took the number meanwhile. */
  moveLink: (userId: string, phone: string) => Promise<boolean>;
};
export type ChangeNumberResult = AddNumberResult | { ok: false; reason: "no_link" };

/**
 * Y16: the signed-in user's number becomes another one, already proven theirs by a code (purpose change). The same checks
 * as adding one (another account's number is number_in_use; a test profile needs a test number); a user with no number
 * adds one instead (no_link). The old number then finds no account.
 */
export async function changeNumber(userId: string, phoneInput: string, deps: ChangeNumberDeps): Promise<ChangeNumberResult> {
  const phone = normalizePhone(phoneInput);
  if (!phone) return { ok: false, reason: "invalid_number" };
  const link = await deps.findLinkByUser(userId);
  if (!link) return { ok: false, reason: "no_link" };
  if (link.phone === phone) return { ok: true, phone };
  const holder = await deps.findLinkByPhone(phone);
  if (holder && holder.userId !== userId) return { ok: false, reason: "number_in_use" };
  const isTest = await deps.userIsTest(userId);
  if (isTest === null) return { ok: false, reason: "no_user" };
  if (isTest && !testNumbers().includes(phone)) return { ok: false, reason: "test_number" };
  if (!(await deps.moveLink(userId, phone))) return { ok: false, reason: "number_in_use" };
  return { ok: true, phone };
}

/**
 * Y12 (TDD 4.5 S4): after a verified `link` code, the signed-in user's number, with Join's checks (`link.ts claimLink`):
 * a number another account holds is refused, a phone-made account's included (the owner joins such a pair by hand), and
 * a test profile needs a number in WHATSAPP_TEST_NUMBERS. The user did not write to us, so no window opens.
 */
export async function addNumber(userId: string, phoneInput: string, deps: AddNumberDeps, now = new Date()): Promise<AddNumberResult> {
  const phone = normalizePhone(phoneInput);
  if (!phone) return { ok: false, reason: "invalid_number" };
  const holder = await deps.findLinkByPhone(phone);
  if (holder && holder.userId !== userId) return { ok: false, reason: "number_in_use" };
  const isTest = await deps.userIsTest(userId);
  if (isTest === null) return { ok: false, reason: "no_user" };
  if (isTest && !testNumbers().includes(phone)) return { ok: false, reason: "test_number" };
  if (!(await deps.addLink(userId, phone, now))) return { ok: false, reason: "number_in_use" };
  return { ok: true, phone };
}

/** The account holding this number, if any (null for a number that does not parse). */
export async function normalizedHolder(phoneInput: string, findLinkByPhone: (phone: string) => Promise<{ userId: string } | null>) {
  const phone = normalizePhone(phoneInput);
  return phone ? findLinkByPhone(phone) : null;
}
