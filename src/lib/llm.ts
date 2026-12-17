import { createHash, createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { z } from "zod";
import { onWorkers } from "@/lib/cloudflare";
import { db } from "@/lib/db";

/**
 * Which service answers the text calls (callJson): "vertex" (the default since 2 Dec; LLM_PROVIDER=vertex since 30 Nov),
 * Gemini on Google Cloud's Vertex AI through its OpenAI-compatible endpoint, signed in with a service-account key
 * (VERTEX_SA_KEY, or VERTEX_SA_FILE locally); "gemini" (LLM_PROVIDER=gemini, 21 Nov), Gemini's OpenAI-compatible
 * endpoint with GEMINI_API_KEY; or "openai" only when named. Embeddings follow (embeddingProvider below).
 */
export type LlmProvider = "openai" | "gemini" | "vertex";
export function llmProvider(): LlmProvider {
  const name = process.env.LLM_PROVIDER?.trim().toLowerCase();
  // 2 Dec (owner: "make all use vertex ai"): unset means Vertex; OpenAI only when asked for by name.
  return name === "gemini" || name === "openai" ? name : "vertex";
}

const PROVIDER_NAME: Record<LlmProvider, string> = { openai: "OpenAI", gemini: "Gemini", vertex: "Vertex" };

const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";
const GEMINI_CHAT_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

/** The default text model: OPENAI_MODEL (gpt-4o-mini); on Gemini GEMINI_MODEL, on Vertex VERTEX_MODEL (gemini-2.5-flash). */
export function defaultModel() {
  const provider = llmProvider();
  if (provider === "gemini") return process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  if (provider === "vertex") return process.env.VERTEX_MODEL?.trim() || "gemini-2.5-flash";
  return process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";
}

/**
 * The stronger model for judgement calls (fit.ts): GEMINI_FIT_MODEL (gemini-2.5-pro) on Gemini; on Vertex
 * VERTEX_FIT_MODEL, else the default model (30 Nov: the Vertex project serves no 2.5 Pro); else FIT_MODEL.
 */
export function strongModel(): string | null {
  const provider = llmProvider();
  if (provider === "gemini") return process.env.GEMINI_FIT_MODEL?.trim() || "gemini-2.5-pro";
  if (provider === "vertex") return process.env.VERTEX_FIT_MODEL?.trim() || null;
  return process.env.FIT_MODEL?.trim() || null;
}

/** A model name the provider can serve: off OpenAI, an OpenAI name (gpt-…, o1…) a caller passed becomes the default. */
function modelFor(requested: string | undefined) {
  const name = requested?.trim();
  if (!name) return defaultModel();
  if (llmProvider() !== "openai" && /^(gpt-|o\d)/i.test(name)) return defaultModel();
  return name;
}

const memory = new Map<string, unknown>();

type ServiceAccount = { client_email: string; private_key: string; project_id: string; token_uri?: string };
let vertexToken: { value: string; expiresAt: number } | null = null;

/** The Vertex service account: VERTEX_SA_KEY (its JSON, or that JSON in base64) or VERTEX_SA_FILE (a path to it). */
function serviceAccount(): ServiceAccount {
  for (const name of ["VERTEX_SA_KEY", "VERTEX_SA_FILE"]) loadEnvKey(name);
  const inline = process.env.VERTEX_SA_KEY?.trim();
  const text = inline
    ? inline.startsWith("{") ? inline : Buffer.from(inline, "base64").toString("utf8")
    : process.env.VERTEX_SA_FILE?.trim() ? readFileSync(process.env.VERTEX_SA_FILE.trim(), "utf8") : "";
  if (!text) throw new Error("VERTEX_SA_KEY or VERTEX_SA_FILE is not set");
  const account = JSON.parse(text) as ServiceAccount;
  if (!account.client_email || !account.private_key || !account.project_id) throw new Error("The Vertex service-account key is incomplete");
  return account;
}

/** A Vertex access token (an hour long), made from the service account's signed assertion; renewed 5 minutes early. */
async function vertexAccessToken() {
  if (vertexToken && vertexToken.expiresAt - Date.now() > 5 * 60_000) return vertexToken.value;
  const account = serviceAccount();
  const tokenUri = account.token_uri || "https://oauth2.googleapis.com/token";
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: account.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: tokenUri, iat: now, exp: now + 3600 })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url");
  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!response.ok || !body.access_token) throw new Error(`Vertex sign-in failed (${response.status}${body.error_description ? `: ${body.error_description}` : ""})`);
  vertexToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return vertexToken.value;
}

/** Vertex's OpenAI-compatible chat endpoint for the service account's project (VERTEX_PROJECT, VERTEX_LOCATION: global). */
function vertexChatUrl() {
  const project = process.env.VERTEX_PROJECT?.trim() || serviceAccount().project_id;
  const location = process.env.VERTEX_LOCATION?.trim() || "global";
  const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${project}/locations/${location}/endpoints/openapi/chat/completions`;
}

function loadEnvKey(name: string) {
  if (process.env[name]) return;
  let text = "";
  try {
    text = readFileSync(".env", "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(`${name}=`)) continue;
    let value = trimmed.slice(name.length + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (value) process.env[name] = value;
  }
}

function stripFences(text: string) {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}

async function writeFieldLabel(source: string, label: string, key: string) {
  const labelHash = createHash("sha256").update(label).digest("hex");
  await db.fieldMappingCache.upsert({
    where: { source_labelHash: { source, labelHash } },
    create: { source, labelHash, key },
    update: { key },
  });
}

/** Which queue a call waits in: background batches (reading, skills labels, judging, fit) are capped per process at
 * LLM_BACKGROUND_CONCURRENT; interactive calls (field mapping, guesses, essays during an apply run) never wait behind
 * them (docs/relevance/TDD.md 4.1.3). */
export type LlmLane = "background" | "interactive";
/**
 * How much Gemini thinks before it answers (reasoning_effort; thinking is billed as output). Unset: the model's own
 * default. Sent only to Gemini (AI Studio or Vertex); OpenAI's gpt-4o-mini takes none.
 */
export type Reasoning = "minimal" | "low" | "medium" | "high";
type CallOptions = { lane?: LlmLane; timeoutMs?: number; reasoning?: Reasoning; tries?: number };
/** A user message with an image (readImage): OpenAI's content parts, which Gemini's OpenAI-compatible endpoints take too. */
type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail?: "high" } };

const TRIES = 4;
const MAX_WAIT_MS = 30_000;

function envInt(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

let backgroundRunning = 0;
const backgroundWaiting: Array<() => void> = [];

async function inLane<T>(lane: LlmLane, run: () => Promise<T>): Promise<T> {
  // Not on Cloudflare: a request stopped there never hands its slot back, and each one is alone with its own calls.
  if (lane !== "background" || onWorkers) return run();
  const cap = envInt("LLM_BACKGROUND_CONCURRENT", 6);
  // A finishing call hands its slot straight to the next waiter, so a new caller can never slip in between.
  if (backgroundRunning >= cap) await new Promise<void>((resolve) => backgroundWaiting.push(resolve));
  else backgroundRunning += 1;
  try {
    return await run();
  } finally {
    const next = backgroundWaiting.shift();
    if (next) next();
    else backgroundRunning -= 1;
  }
}

/** Tokens spent by this process since it started (scripts print cost per 1,000 jobs from it). */
export const llmUsage = { calls: 0, input: 0, output: 0 };

/** How long to wait before the next try: the server's Retry-After when it gives one, else 1 s, 2 s, 4 s with jitter. */
function waitMs(response: Response | null, attempt: number) {
  const header = response?.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(ms) && ms >= 0) return Math.min(MAX_WAIT_MS, ms);
  }
  return Math.min(MAX_WAIT_MS, 1000 * 2 ** attempt + Math.floor(Math.random() * 250));
}

/**
 * POST JSON to OpenAI or Gemini (`provider`) with a per-try timeout, retrying a 429, a 5xx, a timeout or a network error
 * at most TRIES times. Any other error status is returned as is for the caller to report.
 */
async function postJson(url: string, payload: unknown, options: CallOptions, provider: LlmProvider = "openai") {
  const keyName = provider === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
  let staticKey = "";
  if (provider !== "vertex") {
    loadEnvKey(keyName);
    staticKey = process.env[keyName] ?? "";
    if (!staticKey) throw new Error(`${keyName} is not set`);
  }
  const timeoutMs = options.timeoutMs ?? envInt("LLM_TIMEOUT_MS", 60_000);
  return inLane(options.lane ?? "interactive", async () => {
    let lastError = "";
    const tries = options.tries ?? TRIES;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      let response: Response | null = null;
      try {
        const apiKey = provider === "vertex" ? await vertexAccessToken() : staticKey;
        response = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status !== 429 && response.status < 500) return response;
        // An account out of credits answers 429 too (insufficient_quota): waiting does not help, so fail at once.
        if (response.status === 429 && /insufficient_quota|credit_balance_exhausted/.test(await response.clone().text().catch(() => ""))) return response;
        lastError = `status ${response.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.name === "TimeoutError" ? `timeout after ${timeoutMs} ms` : error.message : "fetch failed";
      }
      if (attempt < tries - 1) {
        const wait = waitMs(response, attempt);
        console.log(`llm retry attempt=${attempt + 1} reason="${lastError}" waitMs=${wait}`);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    throw new Error(`${PROVIDER_NAME[provider]} request failed after ${tries} tries (${lastError})`);
  });
}

async function complete(system: string, user: string | ContentPart[], requested?: string, options: CallOptions & { text?: boolean; maxTokens?: number } = {}) {
  const started = Date.now();
  const provider = llmProvider();
  const model = modelFor(requested);
  const response = await postJson(
    provider === "gemini" ? GEMINI_CHAT_URL : provider === "vertex" ? vertexChatUrl() : OPENAI_CHAT_URL,
    {
      // Vertex names its models by publisher ("google/gemini-2.5-flash").
      model: provider === "vertex" && !model.includes("/") ? `google/${model}` : model,
      temperature: 0,
      ...(provider !== "openai" && options.reasoning ? { reasoning_effort: options.reasoning } : {}),
      // Gemini's endpoints (AI Studio and Vertex) are held to JSON by the prompt (callJson's system line) and the
      // schema check, not by response_format; OpenAI keeps its JSON mode. readImage asks for plain text.
      ...(provider === "openai" && !options.text ? { response_format: { type: "json_object" } } : {}),
      // A token cap only on OpenAI: Gemini counts its thinking inside max_tokens, so a small cap leaves no answer.
      ...(provider === "openai" && options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    },
    options,
    provider,
  );
  const latencyMs = Date.now() - started;
  const body = (await response.json()) as {
    error?: { message?: string };
    choices?: Array<{ message?: { content?: string | null } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
  };
  if (!response.ok) {
    // Vertex answers an error as a one-item array ([{ error }]); OpenAI and AI Studio as an object.
    const error = Array.isArray(body) ? (body[0] as typeof body | undefined)?.error : body.error;
    throw new Error(error?.message ?? `${PROVIDER_NAME[provider]} request failed (${response.status})`);
  }
  llmUsage.calls += 1;
  llmUsage.input += body.usage?.prompt_tokens ?? 0;
  // Gemini's thinking is billed as output but not counted in completion_tokens (Vertex, 30 Nov): added here.
  const reasoning = body.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
  llmUsage.output += (body.usage?.completion_tokens ?? 0) + (provider === "openai" ? 0 : reasoning);
  console.log(
    `llm tokens model=${model} input=${body.usage?.prompt_tokens ?? 0} output=${body.usage?.completion_tokens ?? 0} reasoning=${reasoning} latencyMs=${latencyMs}`,
  );
  return body.choices?.[0]?.message?.content ?? "";
}

/**
 * The text an image shows (an image CAPTCHA, modules/apply/captcha/ai.ts), on the configured provider (2 Dec: Keka's
 * CAPTCHA read still called OpenAI directly after its credits ran out, and every Keka apply failed after Submit). Plain
 * text back, one try by default: a slow or refused read is dropped and the caller loads a new image.
 */
export async function readImage(
  system: string,
  prompt: string,
  image: { data: Buffer; mime?: string },
  options: { timeoutMs?: number; maxTokens?: number; reasoning?: Reasoning; tries?: number } = {},
) {
  const url = `data:${image.mime ?? "image/png"};base64,${image.data.toString("base64")}`;
  return complete(system, [{ type: "image_url", image_url: { url, detail: "high" } }, { type: "text", text: prompt }], undefined, {
    lane: "interactive",
    text: true,
    tries: options.tries ?? 1,
    timeoutMs: options.timeoutMs,
    maxTokens: options.maxTokens,
    reasoning: options.reasoning,
  });
}

/**
 * Which service makes the vectors: EMBEDDING_PROVIDER, else Vertex when the text calls are on Vertex (30 Nov, owner: "we
 * don't want to use OpenAI at all now"), else OpenAI. Vectors of two models cannot be compared, so a switch clears every
 * stored vector and makes them again (scripts/reembed.ts).
 */
export type EmbeddingProvider = "openai" | "vertex";
export function embeddingProvider(): EmbeddingProvider {
  const name = process.env.EMBEDDING_PROVIDER?.trim().toLowerCase();
  if (name === "openai" || name === "vertex") return name;
  return llmProvider() === "vertex" ? "vertex" : "openai";
}

/** The model behind the vectors: VERTEX_EMBEDDING_MODEL (gemini-embedding-001) or OPENAI_EMBEDDING_MODEL (text-embedding-3-small). */
export function embeddingModel() {
  return embeddingProvider() === "vertex"
    ? process.env.VERTEX_EMBEDDING_MODEL?.trim() || "gemini-embedding-001"
    : process.env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small";
}
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * Every similarity threshold (the feed's 0.35 floor and 0.45-0.6 bands, answer memory's 0.54 and 0.45) was measured on
 * OpenAI text-embedding-3-small. Gemini's cosines sit higher and closer together, so each SQL similarity is put back on
 * that scale: openai = (cosine - b) / a. Measured 30 Nov on the real profiles: 1,080 resume-job pairs at 512 dimensions
 * (r 0.86, gemini = 0.338 openai + 0.563) and 1,560 question-wording pairs at 1536 (r 0.92, gemini = 0.331 openai + 0.673).
 */
export function similarityScale(kind: "job" | "label"): { a: number; b: number } {
  if (embeddingProvider() !== "vertex") return { a: 1, b: 0 };
  return kind === "job" ? { a: 0.338, b: 0.563 } : { a: 0.331, b: 0.673 };
}

/** Gemini embeddings on Vertex: a few dozen texts per call (each job text is ~500 tokens). */
const VERTEX_EMBED_BATCH = 50;

async function embedOnVertex(texts: string[], dimensions: number, lane?: LlmLane): Promise<number[][]> {
  const account = process.env.VERTEX_PROJECT?.trim() || serviceAccount().project_id;
  const location = process.env.VERTEX_LOCATION?.trim() || "global";
  const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
  const url = `https://${host}/v1/projects/${account}/locations/${location}/publishers/google/models/${embeddingModel()}:predict`;
  const out: number[][] = [];
  for (let start = 0; start < texts.length; start += VERTEX_EMBED_BATCH) {
    const batch = texts.slice(start, start + VERTEX_EMBED_BATCH);
    const started = Date.now();
    const response = await postJson(
      url,
      // SEMANTIC_SIMILARITY: the same task on both sides (resume and job, question and question), as measured above.
      { instances: batch.map((content) => ({ content, task_type: "SEMANTIC_SIMILARITY" })), parameters: { outputDimensionality: dimensions } },
      { lane },
      "vertex",
    );
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      predictions?: Array<{ embeddings?: { values?: number[]; statistics?: { token_count?: number } } }>;
    };
    if (!response.ok || !body.predictions) throw new Error(body.error?.message ?? `Vertex embeddings failed (${response.status})`);
    const tokens = body.predictions.reduce((sum, item) => sum + (item.embeddings?.statistics?.token_count ?? 0), 0);
    console.log(`llm embed model=${embeddingModel()} inputs=${batch.length} tokens=${tokens} latencyMs=${Date.now() - started}`);
    for (const item of body.predictions) {
      if (!item.embeddings?.values) throw new Error("Vertex embeddings: a text came back without a vector");
      out.push(item.embeddings.values);
    }
  }
  return out;
}

/**
 * One vector per text, in order. Used to find a user's past questions that mean the same thing (modules/answers), and
 * to match resumes with jobs by meaning (modules/jobs/semantic.ts, 512 dimensions).
 */
export async function embed(texts: string[], options?: { dimensions?: number; lane?: LlmLane }): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (embeddingProvider() === "vertex") return embedOnVertex(texts, options?.dimensions ?? EMBEDDING_DIMENSIONS, options?.lane);
  const out: number[][] = [];
  // The API takes many inputs per call; keep batches modest.
  for (let start = 0; start < texts.length; start += 256) {
    const batch = texts.slice(start, start + 256);
    const started = Date.now();
    const response = await postJson(
      "https://api.openai.com/v1/embeddings",
      { model: embeddingModel(), input: batch, dimensions: options?.dimensions ?? EMBEDDING_DIMENSIONS },
      { lane: options?.lane },
    );
    const body = (await response.json()) as {
      error?: { message?: string };
      data?: Array<{ index: number; embedding: number[] }>;
      usage?: { prompt_tokens?: number };
    };
    if (!response.ok || !body.data) throw new Error(body.error?.message ?? `OpenAI embeddings failed (${response.status})`);
    console.log(`llm embed inputs=${batch.length} tokens=${body.usage?.prompt_tokens ?? 0} latencyMs=${Date.now() - started}`);
    for (const item of [...body.data].sort((a, b) => a.index - b.index)) out.push(item.embedding);
  }
  return out;
}

/**
 * The model's JSON. Gemini now and then drops a stray word on a line of its own into an otherwise good answer (17 Dec:
 * one batch of verdicts asked again for it, 21 s more on a first feed); such a line cannot be part of JSON, not even
 * inside a string, so it is left out and the answer read again. The schema still checks what comes back.
 */
export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const kept = raw.split("\n").filter((line) => !/^\s*(?!(?:true|false|null)\s*$)[\p{L}][\p{L}\p{N}_-]*\s*$/u.test(line)).join("\n");
    if (kept === raw) throw error;
    return JSON.parse(kept);
  }
}

export async function callJson<T>(
  schema: z.ZodType<T>,
  system: string,
  user: string,
  options?: { cacheKey?: string; fieldLabel?: { source: string; label: string }; model?: string } & CallOptions,
): Promise<T> {
  if (options?.cacheKey && memory.has(options.cacheKey)) {
    console.log(`llm cache hit ${options.cacheKey}`);
    return memory.get(options.cacheKey) as T;
  }

  const jsonSystem = `${system}\n\nRespond with one JSON object only. Do not use markdown fences.`;
  let lastError = "invalid json";
  let parsed: T | null = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prompt = attempt === 0 ? user : `${user}\n\nThe previous response failed validation: ${lastError}`;
    const raw = stripFences(await complete(jsonSystem, prompt, options?.model, { lane: options?.lane, timeoutMs: options?.timeoutMs, reasoning: options?.reasoning }));
    try {
      parsed = schema.parse(parseJson(raw));
      break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "invalid json";
      parsed = null;
    }
  }

  if (parsed === null) {
    throw new Error(`callJson failed validation: ${lastError}`);
  }

  if (options?.cacheKey) memory.set(options.cacheKey, parsed);

  if (options?.fieldLabel && parsed && typeof parsed === "object" && "key" in parsed) {
    const key = (parsed as { key?: unknown }).key;
    if (typeof key === "string") {
      await writeFieldLabel(options.fieldLabel.source, options.fieldLabel.label, key);
    }
  }

  return parsed;
}
