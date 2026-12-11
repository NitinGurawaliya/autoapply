import { NextResponse } from "next/server";
import { suggestCompanies } from "@/modules/jobs/employer-pages";

/**
 * The company box's suggestions (Phase C, C4): hiring companies for a typed name, public and the same for everyone, so
 * a CDN keeps each answer five minutes. Names, logos and counts only.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const rows = await suggestCompanies(q).catch(() => []);
  return NextResponse.json({ rows }, { headers: { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600" } });
}
