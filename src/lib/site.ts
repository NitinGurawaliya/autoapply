// The public site's fixed facts (docs/tasks/11-landing.md, L1): the WhatsApp number a visitor starts on, and the words
// already typed for them. The owner approved printing the number on 7 Dec. WHATSAPP_NUMBER_E164 (the number the
// worker answers on) wins when it is set, so the page never points at a number nobody is listening on.

const PUBLIC_NUMBER = "919466444175";
const FIRST_MESSAGE = "Hi";

/** Digits of the number the chat runs on. */
export function whatsappDigits() {
  const fromEnv = (process.env.WHATSAPP_NUMBER_E164 ?? "").replace(/\D/g, "");
  return fromEnv.length >= 8 ? fromEnv : PUBLIC_NUMBER;
}

/** WhatsApp's click-to-chat link, with "Hi" typed: opens the app on a phone and WhatsApp Web on a computer. */
export function whatsappStartUrl() {
  return `https://wa.me/${whatsappDigits()}?text=${encodeURIComponent(FIRST_MESSAGE)}`;
}

/** "+91 94664 44175" for an Indian number; other numbers as "+<digits>". */
export function whatsappDisplay() {
  const digits = whatsappDigits();
  return digits.length === 12 && digits.startsWith("91") ? `+91 ${digits.slice(2, 7)} ${digits.slice(7)}` : `+${digits}`;
}

/** The scan code in public/ is drawn for this exact link; it is shown only while the link is still that one. */
export const WHATSAPP_QR_FOR = `https://wa.me/${PUBLIC_NUMBER}?text=${FIRST_MESSAGE}`;
