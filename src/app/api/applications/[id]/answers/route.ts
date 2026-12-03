import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { answerRowSchema, submitAnswers } from "@/modules/answers";

// The save and the resume live in modules/answers/submit.ts, shared with the WhatsApp chat (Phase Y, Y4), so an answer
// given in either place does the same thing. The checks and the answers are the same as before the move.
const bodySchema = z.object({
  answers: z.array(answerRowSchema).min(1).max(40),
});

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  // The application is checked first (404, 409), the body after (400), as this route always answered.
  const result = await submitAnswers({ userId: user.id, applicationId: id, answers: parsed.success ? parsed.data.answers : null });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}
