import { NextResponse } from "next/server";
import { z } from "zod";
import { mockFormEnabled } from "@/lib/mock-gate";
import { mockDirectRespond, mockRespondReply } from "../../../../../mock";

// The mock Naukri chat bot (K4b): takes each answer; the page itself shows the next question. A conversation the apply
// service opened for the page's own body (the direct path, docs/naukri/TDD.md 13.19) gets the next question as JSON.
const directSchema = z.object({
  conversation: z.string().max(120),
  input: z.object({ text: z.array(z.string().max(2000)).max(30).optional(), id: z.array(z.string().max(40)).max(30).optional() }),
});

export async function POST(req: Request) {
  if (!mockFormEnabled()) return new NextResponse("Not found", { status: 404 });
  const direct = directSchema.safeParse(await req.json().catch(() => null));
  if (direct.success) {
    const reply = mockDirectRespond(direct.data.conversation, direct.data.input);
    return NextResponse.json(reply.json, { status: reply.status });
  }
  return NextResponse.json(mockRespondReply());
}
