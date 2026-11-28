import { env } from "@/lib/env";

export type ChargeResult =
  | { kind: "success"; reference: string; amountKobo: number; currency: string }
  | { kind: "declined"; message: string }
  | { kind: "unknown"; message: string };

export type VerifyResult =
  | { kind: "success"; amountKobo: number; currency: string }
  | { kind: "failed"; message: string }
  | { kind: "pending" }
  | { kind: "not_found" }
  | { kind: "unknown"; message: string };

export type PaystackClient = {
  mode: "test" | "simulated" | "dry_run";
  chargeAuthorization(p: { authorizationCode: string; email: string; amountKobo: number; reference: string }): Promise<ChargeResult>;
  verify(reference: string): Promise<VerifyResult>;
};

/** The test-mode lock. Anything that is not an sk_test_ key is refused. */
export function assertTestKey(key: string): void {
  if (!key.startsWith("sk_test_")) {
    throw new Error("Billwise refuses to run with a Paystack key that is not sk_test_. Live keys are never allowed.");
  }
}

const BASE = "https://api.paystack.co";

export class HttpPaystack implements PaystackClient {
  mode = "test" as const;
  constructor(private key: string) {
    assertTestKey(key);
  }

  private async call(path: string, init?: RequestInit) {
    return fetch(BASE + path, {
      ...init,
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  }

  async chargeAuthorization(p: { authorizationCode: string; email: string; amountKobo: number; reference: string }): Promise<ChargeResult> {
    let res: Response;
    try {
      res = await this.call("/transaction/charge_authorization", {
        method: "POST",
        body: JSON.stringify({
          authorization_code: p.authorizationCode,
          email: p.email,
          amount: p.amountKobo,
          currency: "NGN",
          reference: p.reference,
        }),
      });
    } catch (err) {
      return { kind: "unknown", message: "network: " + (err instanceof Error ? err.message : String(err)) };
    }
    const body = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: Record<string, unknown> } | null;
    if (res.status >= 500 || !body) return { kind: "unknown", message: `http ${res.status}` };
    const message = String(body.message ?? "");
    if (res.status >= 400) {
      // A duplicate reference means an earlier attempt reached Paystack: verify, never resend.
      if (/duplicate/i.test(message)) return { kind: "unknown", message };
      return { kind: "declined", message: message || `http ${res.status}` };
    }
    const status = String(body.data?.status ?? "");
    if (status === "success") {
      return {
        kind: "success",
        reference: String(body.data?.reference ?? p.reference),
        amountKobo: Number(body.data?.amount ?? p.amountKobo),
        currency: String(body.data?.currency ?? "NGN"),
      };
    }
    if (status === "failed" || status === "abandoned" || status === "reversed") {
      return { kind: "declined", message: String(body.data?.gateway_response ?? message ?? status) };
    }
    return { kind: "unknown", message: `status ${status || "missing"}` };
  }

  async verify(reference: string): Promise<VerifyResult> {
    let res: Response;
    try {
      res = await this.call(`/transaction/verify/${encodeURIComponent(reference)}`);
    } catch (err) {
      return { kind: "unknown", message: "network: " + (err instanceof Error ? err.message : String(err)) };
    }
    const body = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: Record<string, unknown> } | null;
    if (res.status === 404 || (res.status === 400 && /not found/i.test(String(body?.message)))) return { kind: "not_found" };
    if (!res.ok || !body?.data) return { kind: "unknown", message: `http ${res.status}` };
    if (body.data.domain && body.data.domain !== "test") return { kind: "unknown", message: "non-test transaction" };
    const status = String(body.data.status ?? "");
    if (status === "success") return { kind: "success", amountKobo: Number(body.data.amount), currency: String(body.data.currency) };
    if (["failed", "abandoned", "reversed"].includes(status)) return { kind: "failed", message: String(body.data.gateway_response ?? status) };
    return { kind: "pending" };
  }

  async initialize(p: { email: string; amountKobo: number; reference: string; callbackUrl: string }) {
    const res = await this.call("/transaction/initialize", {
      method: "POST",
      body: JSON.stringify({
        email: p.email,
        amount: p.amountKobo,
        currency: "NGN",
        reference: p.reference,
        callback_url: p.callbackUrl,
        channels: ["card"],
      }),
    });
    const body = (await res.json()) as { status: boolean; message: string; data?: { authorization_url: string } };
    if (!res.ok || !body.data) throw new Error(body.message || "initialize failed");
    return body.data.authorization_url;
  }

  async verifyAuthorization(reference: string) {
    const res = await this.call(`/transaction/verify/${encodeURIComponent(reference)}`);
    const body = (await res.json()) as {
      data?: { status: string; authorization?: { authorization_code: string; last4: string; reusable: boolean } };
    };
    return body.data;
  }
}

/** Used in fixtures mode without a key. No network, nothing real; every charge is recorded as simulated. */
export class SimulatedPaystack implements PaystackClient {
  mode = "simulated" as const;
  private refs = new Map<string, { amountKobo: number }>();
  async chargeAuthorization(p: { amountKobo: number; reference: string }): Promise<ChargeResult> {
    this.refs.set(p.reference, { amountKobo: p.amountKobo });
    return { kind: "success", reference: p.reference, amountKobo: p.amountKobo, currency: "NGN" };
  }
  async verify(reference: string): Promise<VerifyResult> {
    const r = this.refs.get(reference);
    return r ? { kind: "success", amountKobo: r.amountKobo, currency: "NGN" } : { kind: "not_found" };
  }
}

/** Trap Pack client: throws if anything tries to charge. */
export class DryRunPaystack implements PaystackClient {
  mode = "dry_run" as const;
  charges = 0;
  async chargeAuthorization(): Promise<ChargeResult> {
    this.charges++;
    throw new Error("DRY RUN: a charge was attempted");
  }
  async verify(): Promise<VerifyResult> {
    return { kind: "not_found" };
  }
}

let override: PaystackClient | undefined;
let cached: { key: string; client: PaystackClient } | undefined;

export function setPaystack(c: PaystackClient | undefined) {
  override = c;
}

/** Real test-mode client when a key is set (sk_test_ only); simulated in fixtures mode without a key. */
export function getPaystack(): PaystackClient {
  if (override) return override;
  const key = env.paystackSecret;
  if (cached?.key === key) return cached.client;
  let client: PaystackClient;
  if (key) client = new HttpPaystack(key);
  else if (env.inboxSource === "fixtures") client = new SimulatedPaystack();
  else throw new Error("PAYSTACK_SECRET_KEY (sk_test_) is required when INBOX_SOURCE=gmail.");
  cached = { key, client };
  return client;
}
