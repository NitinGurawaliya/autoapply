import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { forgetFeed } from "@/lib/feed-cache";
import { currentGuest, guestOnboardingEnabled, requestAddress, sameOrigin } from "@/lib/guest";
import { remove, upsert } from "@/modules/answers";
import { allowGuestRead, allowGuestSave } from "@/modules/guest";
import { TRACKS } from "@/modules/jobs";
import { invalidLinks, profileSchema, resumeAnswers } from "@/modules/profile";

// D5a (docs/journey/TDD.md 6): the Fix form on "This is you?" for a guest. The same edit schema and answer rules as the
// signed-in PUT /api/profile (a detail changed here becomes the user's answer, one cleared is no answer).
export const runtime = "nodejs";

/** D5b: what the reading screen ticks (the title, years, skills, city) once the guest's resume is read. Its own only. */
export async function GET(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const guest = await currentGuest();
  if (!guest) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  const limit = await allowGuestRead("profile", { guestUserId: guest.userId, ip: requestAddress(req) });
  if (!limit.ok) return NextResponse.json({ error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  const profile = await db.profile.findUnique({ where: { userId: guest.userId }, select: { currentTitle: true, currentCompany: true, yearsExperience: true, skills: true, city: true } });
  if (!profile) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  const skills = Array.isArray(profile.skills) ? profile.skills.filter((skill): skill is string => typeof skill === "string") : [];
  return NextResponse.json({ ...profile, skills }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req: Request) {
  if (!guestOnboardingEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const guest = await currentGuest();
  if (!guest) return NextResponse.json({ error: "no_guest" }, { status: 401 });
  const limit = await allowGuestSave(guest.userId);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });

  const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = profileSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 422 });
  const badLinks = invalidLinks(raw);
  if (badLinks.length > 0) return NextResponse.json({ error: "invalid_link", fields: badLinks }, { status: 422 });
  const existing = await db.profile.findUnique({ where: { userId: guest.userId } });
  if (!existing) return NextResponse.json({ error: "no_guest" }, { status: 401 });

  const profile = parsed.data;
  const tracks = Array.isArray(raw?.tracks) ? [...new Set((raw.tracks as unknown[]).filter((t): t is string => typeof t === "string" && (TRACKS as readonly string[]).includes(t)))] : null;
  await db.profile.update({
    where: { userId: guest.userId },
    data: {
      fullName: profile.fullName, email: profile.email, phone: profile.phone, city: profile.city, country: profile.country,
      linkedin: profile.linkedin, github: profile.github, portfolio: profile.portfolio, yearsExperience: profile.yearsExperience,
      currentTitle: profile.currentTitle, currentCompany: profile.currentCompany,
      skills: profile.skills as Prisma.InputJsonValue, experience: profile.experience as Prisma.InputJsonValue, education: profile.education as Prisma.InputJsonValue,
      ...(tracks ? { tracks } : {}),
    },
  });
  const stored = profileSchema.safeParse({ ...existing, skills: [], experience: [], education: [] });
  const before = new Map(resumeAnswers({ ...profile, ...(stored.success ? stored.data : {}) }).map((row) => [row.key, row.answer]));
  const now = resumeAnswers(profile);
  for (const row of now) {
    if (before.get(row.key) !== row.answer) await upsert(guest.userId, { ...row, source: "user" });
  }
  for (const key of before.keys()) {
    if (!now.some((row) => row.key === key)) await remove(guest.userId, key);
  }
  forgetFeed(guest.userId);
  return NextResponse.json({ ok: true });
}
