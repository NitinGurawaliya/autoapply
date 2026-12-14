import { NextResponse } from "next/server";
import { mockFormEnabled } from "@/lib/mock-gate";
import { mockHiristHtml } from "./mock";

// The mock Hirist job page (H3): /mock/hirist?job=<id>&flow=<flow>. Its APIs and screening page are under [...path].
export function GET(req: Request) {
  if (!mockFormEnabled()) return new NextResponse("Not found", { status: 404 });
  const url = new URL(req.url);
  return new NextResponse(mockHiristHtml({ jobId: url.searchParams.get("job") ?? "mock", flow: url.searchParams.get("flow") ?? "instant" }), { headers: { "content-type": "text/html; charset=utf-8" } });
}
