import { z } from "zod";

/**
 * A crash in a user's browser, sent by the error screens (lib/client-error.ts), written to the server log so it can be
 * found in Vercel's logs: nothing else records browser errors. No session needed (a crash can happen signed out), no
 * user id kept, and anything that looks like an email or phone number is masked before it is logged.
 */
const report = z.object({
  boundary: z.string().max(40),
  name: z.string().max(100).optional(),
  message: z.string().max(500).optional(),
  digest: z.string().max(100).optional(),
  stack: z.string().max(2000).optional(),
  path: z.string().max(300).optional(),
});

const mask = (text: string) => text.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<email>").replace(/\+?\d[\d\s-]{7,}\d/g, "<number>");

export async function POST(request: Request) {
  const text = await request.text();
  if (text.length > 4000) return new Response(null, { status: 413 });
  let parsed;
  try {
    parsed = report.safeParse(JSON.parse(text));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!parsed.success) return new Response(null, { status: 400 });
  const r = parsed.data;
  const head = `${r.boundary} ${(r.path ?? "?").split("?")[0]} ${r.name ?? "Error"}: ${mask((r.message ?? "").replace(/\s+/g, " "))}`;
  console.error(`client-error: ${head}${r.digest ? ` digest=${r.digest}` : ""}${r.stack ? `\n${mask(r.stack)}` : ""}`);
  return new Response(null, { status: 204 });
}
