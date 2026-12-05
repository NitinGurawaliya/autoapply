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
  /** How the user was made and the linked number, or null when there is no such user. */
  findIdentity(userId: string): Promise<{ createdVia: string; phone: string | null } | null>;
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
