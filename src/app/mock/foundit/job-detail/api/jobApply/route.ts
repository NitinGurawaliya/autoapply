import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { mockFormEnabled } from "@/lib/mock-gate";
import { mockFounditStep } from "../../../mock";

// The mock Foundit apply step (F5): the screening answers or the profile to use, after canJobApply's 400 (mock.ts).
const bodySchema = z.object({
  job: z.object({ jobId: z.union([z.number(), z.string().max(40)]) }),
  answers: z.array(z.object({ question: z.string().max(500), type: z.string().max(20), questionNumber: z.number(), answer: z.string().max(500) })).max(30).optional(),
  profileId: z.number().optional(),
  multipleProfilePopUpVisible: z.boolean().optional(),
});

export async function POST(req: Request) {
  if (!mockFormEnabled()) return new NextResponse("Not found", { status: 404 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const reply = mockFounditStep(parsed.data, new URL(req.url).searchParams.get("flow") ?? "instant");
  if (reply.record) await db.mockSubmission.create({ data: { payload: { site: "foundit", ...reply.record, path: "direct" } } });
  return NextResponse.json(reply.json, { status: reply.status });
}
