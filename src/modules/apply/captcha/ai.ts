import { Buffer } from "node:buffer";
import { readImage } from "@/lib/llm";

// Image CAPTCHAs are read by the configured model through lib/llm.ts readImage (2 Dec: this file called OpenAI directly,
// and once OpenAI's credits ran out every Keka apply failed after Submit; Vertex reads them now, like every other call).

// One read took 40 s on 21 Nov: a slow read is dropped and the next image read instead.
const READ_TIMEOUT_MS = 20000;

/** Keka's CAPTCHA: the text in the image, as the model gives it (the adapter trims it). */
export async function analyzeTestImage(image: Buffer): Promise<string> {
  if (!Buffer.isBuffer(image) || image.length === 0) {
    throw new Error("Invalid or empty image buffer");
  }
  const result = await readImage(
    "You read the text in an image.",
    "I need you to look at the image that I'm sending, extract the text, and return only the text, nothing else. ",
    { data: image },
    { maxTokens: 200, timeoutMs: READ_TIMEOUT_MS, reasoning: "low", tries: 2 },
  );
  if (!result) {
    throw new Error("The model returned an empty response");
  }
  return result;
}

/** An error that no new image fixes (no key, a refused key, no credit): the form goes to a person instead. */
export function modelUnavailable(error: unknown) {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  const status = (error as { status?: number } | null)?.status;
  return (
    status === 401 ||
    status === 403 ||
    /OPENAI_API_KEY|GEMINI_API_KEY|VERTEX_SA|insufficient_quota|credit_balance_exhausted|no credits|billing|Incorrect API key|PERMISSION_DENIED|Vertex sign-in/i.test(text)
  );
}

/**
 * An image CAPTCHA's characters, read for a board whose form the worker submits (Zoho Recruit, 21 Nov). Stricter than
 * analyzeTestImage (Keka's): the model is told to answer with the characters alone, and its answer is cleaned (quotes,
 * spaces, a lead-in like "The text is:" dropped) and kept only when it is letters and digits within
 * `minLength`..`maxLength`. `length`, when the board's CAPTCHA always has that many characters: the model is told so,
 * and any other length is refused (a read one character short or long is wrong, and a new image costs a second where a
 * refused CAPTCHA costs filling the whole form again). Anything refused is null: the caller loads a new image and reads
 * again, never submits it. A missing key or an API error throws, so the caller can hand the form to a person instead.
 */
export async function readCaptcha(
  image: Buffer,
  options: { minLength?: number; maxLength?: number; length?: number } = {},
): Promise<string | null> {
  if (!Buffer.isBuffer(image) || image.length === 0) return null;
  const minLength = options.length ?? options.minLength ?? 4;
  const maxLength = options.length ?? options.maxLength ?? 10;
  const count = options.length ? ` It has exactly ${options.length} characters.` : "";
  const reply = await readImage(
    "You transcribe the characters shown in a distorted text image. Reply with the characters only, exactly as shown, preserving upper and lower case, with no spaces, quotes, punctuation or explanation. If the image shows no readable characters, reply with NONE.",
    `The characters in this image:${count}`,
    { data: image },
    { maxTokens: 20, timeoutMs: READ_TIMEOUT_MS, reasoning: "low" },
  );
  return cleanCaptchaText(reply, minLength, maxLength);
}

/** The model's reply → the characters to type, or null when it is not a plausible CAPTCHA answer. */
export function cleanCaptchaText(reply: string, minLength = 4, maxLength = 10): string | null {
  let text = reply.trim();
  // A lead-in the model sometimes adds ("The text is: ab12C", "Answer - ab12C"): the part after its colon or dash.
  const lead = text.match(/^(?:the\s+)?(?:text|characters|captcha|answer)[^:\-]*[:\-]\s*(.+)$/i);
  if (lead) text = lead[1];
  text = text.replace(/[`"'‘’“”.]/g, "").replace(/\s+/g, "");
  if (/^none$/i.test(text)) return null;
  if (!/^[A-Za-z0-9]+$/.test(text)) return null;
  if (text.length < minLength || text.length > maxLength) return null;
  return text;
}
