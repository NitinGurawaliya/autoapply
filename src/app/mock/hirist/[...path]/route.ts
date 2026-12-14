import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { mockFormEnabled } from "@/lib/mock-gate";
import { isMockHiristPage, MOCK_HIRIST_PATH, mockHirist, mockHiristHtml, newMockHiristRun, newMockHiristStore, type MockHiristRun } from "../mock";

// The mock Hirist (H3): its screening page and both of Hirist's APIs, for a test profile's apply by either path. An apply it
// takes is recorded as a MockSubmission (shown on /mock/submissions). Sessions are told apart by x-mock-run; the newest
// 200 are kept. What Hirist knows across sessions (the jobs applied to) lasts as long as the server.
const runs = new Map<string, MockHiristRun>();
const store = newMockHiristStore();

async function answer(req: Request) {
  // Anonymous endpoints that write to the database: only where the mock form is meant to exist.
  if (!mockFormEnabled()) return new NextResponse("Not found", { status: 404 });
  const url = new URL(req.url);
  const path = url.pathname.slice(MOCK_HIRIST_PATH.length);
  const flow = url.searchParams.get("flow") ?? "instant";
  if (req.method === "GET" && isMockHiristPage(path)) {
    return new NextResponse(mockHiristHtml({ jobId: url.searchParams.get("job") ?? path.split("/")[2] ?? "mock", flow }), { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const id = req.headers.get("x-mock-run")?.slice(0, 64) ?? "none";
  let run = runs.get(id);
  if (!run) {
    run = newMockHiristRun();
    runs.set(id, run);
    if (runs.size > 200) runs.delete(runs.keys().next().value as string);
  }
  const body = req.method === "POST" ? await req.json().catch(() => null) : null;
  const reply = mockHirist({ run, store, method: req.method, path, flow, query: url.searchParams, body });
  if (reply.sent?.kind === "apply") await db.mockSubmission.create({ data: { payload: { site: "hirist", jobId: (url.searchParams.get("jobcode") ?? "mock").slice(0, 80), path: "mock" } } });
  return NextResponse.json(reply.json, { status: reply.status });
}

export const GET = answer;
export const POST = answer;
