import { after, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { clearGuestCookie, currentGuest, guestOnboardingEnabled, requestAddress, sameOrigin, setGuestCookie } from "@/lib/guest";
import { isSecureRequest } from "@/lib/phone-session";
import { enqueueGuestWarm } from "@/lib/queue";
import { allowGuestUpload, countFirstUpload, createGuest, deleteGuest } from "@/modules/guest";
import { parseResumePdf } from "@/modules/profile";
import { saveParsedResume } from "@/modules/profile/parseResume";

// D5a (docs/journey/TDD.md 4.5, 6): a signed-out visitor's resume. The limits first, then the read; only a resume that was
// read makes a guest (a User with createdVia "guest") and its cookie. A guest's second upload replaces its resume.
export const maxDuration = 60;
export const runtime = "nodejs";

// Under Vercel's 4.5 MB request body cap, so a too-big file gets our answer, not the platform's 413.
const MAX_BYTES = 4_000_000;
// The multipart wrapper around the file: boundaries, headers, the name.
const FORM_OVERHEAD = 64_000;

export async function POST(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const secure = isSecureRequest(req);
  // Signed in: the guest cookie is ignored and cleared; the signed-in upload is /api/profile/resume.
  if (await getCurrentUser()) return clearGuestCookie(NextResponse.json({ error: "signed_in" }, { status: 409 }), secure);

  // Refused on the declared length before the body is read; the file's own size is checked again below.
  const declared = Number(req.headers.get("content-length") ?? "");
  if (!Number.isFinite(declared) || declared <= 0 || declared > MAX_BYTES + FORM_OVERHEAD) return NextResponse.json({ error: "pdf_required" }, { status: 413 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("resume");
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_BYTES || !file.name.toLowerCase().endsWith(".pdf")) {
    return NextResponse.json({ error: "pdf_required" }, { status: 400 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!new TextDecoder().decode(bytes.subarray(0, 5)).startsWith("%PDF")) return NextResponse.json({ error: "pdf_required" }, { status: 400 });

  const guest = await currentGuest();
  const verdict = await allowGuestUpload({ ip: requestAddress(req), guestUserId: guest?.userId ?? null });
  if (!verdict.ok) {
    const headers = { "Retry-After": String(verdict.retryAfterSeconds) };
    if (verdict.error === "guests_full") return NextResponse.json({ error: "guests_full", retryAfterSeconds: verdict.retryAfterSeconds }, { status: 503, headers });
    return NextResponse.json({ error: "rate_limited", retryAfterSeconds: verdict.retryAfterSeconds }, { status: 429, headers });
  }

  const parsed = await parseResumePdf(bytes);
  if (!parsed.ok) return NextResponse.json({ error: parsed.failure }, { status: 422 });

  if (guest) {
    const saved = await saveParsedResume(guest.userId, bytes, parsed);
    if (!saved.ok) return NextResponse.json({ error: saved.failure }, { status: 422 });
    after(() => enqueueGuestWarm(guest.userId).catch(() => undefined));
    return NextResponse.json({ ok: true, next: "/onboarding/confirm" });
  }

  const made = await createGuest({ addressKey: verdict.addressKey });
  const saved = await saveParsedResume(made.userId, bytes, parsed).catch(() => ({ ok: false as const, failure: "read_failed" as const }));
  if (!saved.ok) {
    // A read that saved nothing leaves no guest: the row made for it goes now, with anything it stored.
    await deleteGuest(made.userId).catch(() => undefined);
    return NextResponse.json({ error: saved.failure }, { status: 422 });
  }
  await countFirstUpload(made.userId);
  after(() => enqueueGuestWarm(made.userId).catch(() => undefined));
  return setGuestCookie(NextResponse.json({ ok: true, next: "/onboarding/confirm" }), made.token, secure);
}
