import { z } from "zod";

/**
 * Phase B (docs/payments/TDD.md 4.1): the few Dodo Payments calls Wingman makes, over plain fetch. Test or live from
 * DODO_PAYMENTS_ENVIRONMENT; the key never appears in an error or a log line. Reads and updates are tried twice on a
 * network error, a 429 or a 5xx; creating a checkout is tried once (a retry could open a second session).
 */

const HOSTS = { test_mode: "https://test.dodopayments.com", live_mode: "https://live.dodopayments.com" } as const;
const TIMEOUT_MS = 10_000;

export class DodoError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
    this.name = "DodoError";
  }
  /** Worth trying again later (Dodo or the network), as opposed to a request Dodo refused. */
  get transient() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export function dodoEnvironment(): keyof typeof HOSTS {
  return process.env.DODO_PAYMENTS_ENVIRONMENT === "live_mode" ? "live_mode" : "test_mode";
}

export function billingConfigured() {
  return Boolean(process.env.DODO_PAYMENTS_API_KEY && process.env.DODO_PRO_PRODUCT_ID);
}

export function proProductId() {
  const id = process.env.DODO_PRO_PRODUCT_ID;
  if (!id) throw new DodoError(0, "not_configured", "DODO_PRO_PRODUCT_ID is not set");
  return id;
}

// Tests swap the transport (scripts/billing-webhook-test.ts); everything else goes to Dodo.
type Transport = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: unknown }>;
let transport: Transport | null = null;
export function setDodoTransport(next: Transport | null) {
  priceCache = null;
  transport = next;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function send(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  if (transport) return transport(method, path, body);
  const key = process.env.DODO_PAYMENTS_API_KEY;
  if (!key) throw new DodoError(0, "not_configured", "DODO_PAYMENTS_API_KEY is not set");
  const response = await fetch(`${HOSTS[dodoEnvironment()]}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

async function call<T>(method: string, path: string, schema: z.ZodType<T>, body?: unknown, { retry = method !== "POST" } = {}): Promise<T> {
  let last: DodoError | null = null;
  for (let attempt = 0; attempt < (retry ? 2 : 1); attempt += 1) {
    if (attempt > 0) await wait(600);
    let result: { status: number; json: unknown };
    try {
      result = await send(method, path, body);
    } catch (error) {
      if (error instanceof DodoError) throw error;
      last = new DodoError(0, "network", `Dodo ${method} ${path.split("?")[0]}: ${(error as Error).name}`);
      continue;
    }
    if (result.status >= 200 && result.status < 300) {
      const parsed = schema.safeParse(result.json);
      if (!parsed.success) throw new DodoError(result.status, "unexpected_response", `Dodo ${method} ${path.split("?")[0]}: unexpected response`);
      return parsed.data;
    }
    const code = errorCode(result.json);
    last = new DodoError(result.status, code, `Dodo ${method} ${path.split("?")[0]}: ${result.status}${code ? ` ${code}` : ""}`);
    if (!last.transient) throw last;
  }
  throw last ?? new DodoError(0, "network", "Dodo: no answer");
}

function errorCode(json: unknown) {
  if (json && typeof json === "object") {
    const record = json as Record<string, unknown>;
    for (const key of ["code", "error_code", "type"]) if (typeof record[key] === "string") return (record[key] as string).slice(0, 80);
  }
  return null;
}

const nullableDate = z.string().nullable().optional();

export const dodoSubscription = z.object({
  subscription_id: z.string(),
  status: z.string(),
  product_id: z.string(),
  customer: z.object({ customer_id: z.string() }).passthrough(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  next_billing_date: nullableDate,
  previous_billing_date: nullableDate,
  cancel_at_next_billing_date: z.boolean().nullable().optional(),
  cancelled_at: nullableDate,
  expires_at: nullableDate,
  recurring_pre_tax_amount: z.number().int(),
  currency: z.string(),
  created_at: z.string(),
});
export type DodoSubscription = z.infer<typeof dodoSubscription>;

const session = z.object({ session_id: z.string(), checkout_url: z.string().url() });
const sessionStatus = z.object({ id: z.string(), payment_id: z.string().nullable().optional(), payment_status: z.string().nullable().optional() });
const payment = z.object({
  payment_id: z.string(),
  status: z.string().nullable().optional(),
  subscription_id: z.string().nullable().optional(),
  error_code: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});
const portal = z.object({ link: z.string().url() });
const product = z.object({ price: z.object({ price: z.number().int(), currency: z.string() }).passthrough() }).passthrough();

// Pro's product price, read at most every 10 minutes (a price change in Dodo's dashboard shows within that).
const PRICE_TTL_MS = 10 * 60 * 1000;
let priceCache: { at: number; amount: number; currency: string } | null = null;

/** Forgets the price read, so the next checkout asks Dodo again (tests; a price change). */
export function clearProductPrice() {
  priceCache = null;
}

/** What Dodo will charge for Pro: the product's price in paise and its currency. */
export async function proProductPrice(now = Date.now()): Promise<{ amount: number; currency: string }> {
  if (priceCache && now - priceCache.at < PRICE_TTL_MS) return { amount: priceCache.amount, currency: priceCache.currency };
  const found = await call("GET", `/products/${encodeURIComponent(proProductId())}`, product);
  priceCache = { at: now, amount: found.price.price, currency: found.price.currency };
  return { amount: priceCache.amount, currency: priceCache.currency };
}

export type CheckoutInput = {
  attemptId: string;
  userId: string;
  customer: { customer_id: string } | { email: string; name?: string } | null;
  returnUrl: string;
};

export function createCheckout(input: CheckoutInput) {
  return call("POST", "/checkouts", session, {
    product_cart: [{ product_id: proProductId(), quantity: 1 }],
    ...(input.customer ? { customer: input.customer } : {}),
    // Currency locks at the first charge: always INR with an Indian billing address (TDD 2).
    billing_currency: "INR",
    billing_address: { country: "IN" },
    return_url: input.returnUrl,
    cancel_url: input.returnUrl,
    metadata: { userId: input.userId, attemptId: input.attemptId, app: "wingman" },
  });
}

export const getCheckout = (sessionId: string) => call("GET", `/checkouts/${encodeURIComponent(sessionId)}`, sessionStatus);
export const getPayment = (paymentId: string) => call("GET", `/payments/${encodeURIComponent(paymentId)}`, payment);
export const getSubscription = (subscriptionId: string) => call("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`, dodoSubscription);
export const patchSubscription = (subscriptionId: string, body: { cancel_at_next_billing_date?: boolean; status?: "cancelled"; next_billing_date?: string }) =>
  // The answer is not relied on: every change is read back with getSubscription (sync.ts).
  call("PATCH", `/subscriptions/${encodeURIComponent(subscriptionId)}`, z.unknown(), body);
export const portalSession = (customerId: string, returnUrl: string) =>
  call("POST", `/customers/${encodeURIComponent(customerId)}/customer-portal/session?send_email=false&return_url=${encodeURIComponent(returnUrl)}`, portal, undefined, { retry: true });
