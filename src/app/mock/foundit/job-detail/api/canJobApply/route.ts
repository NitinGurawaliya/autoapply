import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { mockFormEnabled } from "@/lib/mock-gate";
import { mockFounditApply } from "../../../mock";

// The mock Foundit Apply (F5): Foundit's canJobApply, which sends the application. A sent one is recorded as a
// MockSubmission (shown on /mock/submissions). The flow is ?flow= (mock.ts).
export async function GET(req: Request) {
  if (!mockFormEnabled()) return new NextResponse("Not found", { status: 404 });
  const url = new URL(req.url);
  const jobId = (url.searchParams.get("jobId") ?? "").replace(/[^\w-]/g, "").slice(0, 40) || "mock";
  const reply = mockFounditApply(jobId, url.searchParams.get("flow") ?? "instant");
  if (reply.record) await db.mockSubmission.create({ data: { payload: { site: "foundit", ...reply.record, path: "direct" } } });
  return reply.json === null ? new NextResponse("Gateway Timeout", { status: reply.status }) : NextResponse.json(reply.json, { status: reply.status });
}
