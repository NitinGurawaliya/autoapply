// Phase B (docs/payments/TDD.md 4.3, 6): opens Dodo's hosted checkout from the browser. The server picks the price,
// the customer and the return address; this only follows the link, or says in plain words why it can't.

export type CheckoutResult = { ok: true } | { ok: false; kind: "already_pro" | "pending" | "off" | "error"; message: string };

export async function openCheckout(): Promise<CheckoutResult> {
  try {
    const response = await fetch("/api/billing/checkout", { method: "POST" });
    const body = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
    if (response.ok && body.url) {
      window.location.href = body.url;
      return { ok: true };
    }
    if (body.error === "already_pro") return { ok: false, kind: "already_pro", message: "You're already on Pro." };
    if (body.error === "payment_pending") return { ok: false, kind: "pending", message: "Your last payment is still with your bank. Pro starts when it confirms." };
    if (body.error === "not_configured") return { ok: false, kind: "off", message: "Pro isn't open yet." };
    if (body.error === "price_mismatch") return { ok: false, kind: "off", message: "Pro can't be bought right now. Try again later." };
    if (body.error === "profile_required") return { ok: false, kind: "error", message: "Finish your profile first." };
    if (response.status === 429) return { ok: false, kind: "error", message: "Too many tries. Try again in a while." };
    return { ok: false, kind: "error", message: "Couldn't open checkout. Nothing was charged. Try again." };
  } catch {
    return { ok: false, kind: "error", message: "Couldn't open checkout. Check your connection and try again." };
  }
}
