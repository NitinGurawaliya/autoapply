import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { proMatches } from "@/modules/billing";

// Phase B (docs/payments/TDD.md 5.2): the jobs Pro unlocks, for the paywall: how many match, and the best of them.
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!user.hasProfile) return NextResponse.json({ total: 0, jobs: [] });
  try {
    return NextResponse.json(await proMatches(user.id), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.warn(`billing matches: ${(error as Error)?.name ?? "error"}`);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
