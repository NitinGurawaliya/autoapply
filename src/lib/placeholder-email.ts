import { randomUUID } from "node:crypto";

/**
 * Y10 (docs/whatsapp-onboarding/TDD.md 4.3): a user made from a phone number has no email of their own yet, but
 * `User.email` is required and unique (and the Auth.js adapter types it as a string). It gets a placeholder in the
 * reserved `.invalid` domain: random, so it never collides and says nothing about the number. The email employers see
 * is `Profile.email`; the placeholder is never shown, never put on a form and never copied into a profile.
 */

const DOMAIN = "@users.swipeapply.invalid";

export function placeholderEmail() {
  return `phone-${randomUUID()}${DOMAIN}`;
}

export function isPlaceholderEmail(email: string | null | undefined) {
  return Boolean(email && email.trim().toLowerCase().endsWith(DOMAIN));
}

/** The email as a person's address: "" for a placeholder or nothing. */
export function realEmail(email: string | null | undefined) {
  return email && !isPlaceholderEmail(email) ? email.trim() : "";
}
