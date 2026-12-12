/**
 * D5a (docs/journey/TDD.md): a signed-out visitor's resume (a User with createdVia "guest"), its limits, the claim at
 * sign-in and the 24 h deletion. Imported by web routes and the worker; never imports modules/apply. The cookie itself is
 * web only (lib/guest.ts).
 */
export { createGuest, isGuest, GUEST_CLAIMING, GUEST_DELETING, GUEST_HOURS, type NewGuest } from "./store";
export { addressForLimits, allowGuestRead, allowGuestSave, GUEST_READ_LIMITS, allowGuestUpload, countFirstUpload, guestAddressKey, GUEST_UPLOAD_MAX_BYTES, uploadLengthOk, type UploadVerdict } from "./limits";
export { claimGuest, SHEET_KEYS, type ClaimResult, type ClaimTarget } from "./claim";
export { deleteGuest, expiredGuests, sweepGuests, type DeleteGuestResult } from "./sweep";
export { guestSwipe, type GuestSwipeResult } from "./swipes";
export { claimIntentValid, CLAIM_INTENT_SECONDS, GOOGLE_INTENT_SECONDS, googleIntentOk, guestTag, guestTokenHash, newClaimIntent, newGuestToken } from "./token";
