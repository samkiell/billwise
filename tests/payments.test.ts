import { afterEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { bills, events, jobs, paymentIntents, settings } from "@/db/schema";
import { fixtureToEmail, loadFixture } from "@/agent/fixtures";
import { processEmail } from "@/agent/pipeline";
import { approveIntent, rejectIntent } from "@/approvals/approve";
import { executePayment, referenceFor } from "@/payments/executor";
import { assertTestKey, getPaystack, HttpPaystack, setPaystack, SimulatedPaystack, type ChargeResult, type PaystackClient, type VerifyResult } from "@/payments/paystack";
import { handlePaystackEvent, verifyPaystackSignature } from "@/payments/webhook";
import { hmac } from "@/lib/crypto";
import { setPaused } from "@/lib/settings";
import { drain, runOnce } from "@/jobs/runner";
import { addDays } from "@/lib/format";
import { setupTestDb, type TestEnv } from "./helpers";

let t: TestEnv | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  vi.unstubAllEnvs();
});

class FakePaystack implements PaystackClient {
  mode = "test" as const;
  charges: string[] = [];
  constructor(
    private charge: (ref: string) => ChargeResult,
    private verifier: (ref: string) => VerifyResult = () => ({ kind: "not_found" }),
  ) {}
  async chargeAuthorization(p: { reference: string }) {
    this.charges.push(p.reference);
    return this.charge(p.reference);
  }
  async verify(ref: string) {
    return this.verifier(ref);
  }
}

async function pendingSpotify(env: TestEnv) {
  const r = await processEmail(fixtureToEmail(loadFixture("spotify-renewal-same")));
  const [intent] = await env.db.select().from(paymentIntents).where(eq(paymentIntents.id, r.intentId!));
  const nonce = env.telegram.messages[0]!.keyboard![0]![0]!.data.split(":")[2]!;
  return { intent: intent!, nonce };
}

async function makeJobsDue(env: TestEnv) {
  await env.db.update(jobs).set({ runAt: new Date(Date.now() - 1000) }).where(eq(jobs.status, "queued"));
}

describe("approval gate", () => {
  test("concurrent web and Telegram approvals: exactly one wins, one charge", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    const { intent, nonce } = await pendingSpotify(t);
    const results = await Promise.all([
      approveIntent({ intentId: intent.id, via: "web" }),
      approveIntent({ intentId: intent.id, via: "telegram", nonce }),
      approveIntent({ intentId: intent.id, via: "web" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "already_decided")).toBe(true);
    const payJobs = await t.db.select().from(jobs).where(eq(jobs.kind, "payment.execute"));
    expect(payJobs).toHaveLength(1);
    await drain();
    const [paid] = await t.db.select().from(paymentIntents).where(eq(paymentIntents.id, intent.id));
    expect(paid!.status).toBe("paid");
  });

  test("first action wins: a reject after an approve is refused and vice versa", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    const { intent, nonce } = await pendingSpotify(t);
    expect((await rejectIntent({ intentId: intent.id, via: "web" })).ok).toBe(true);
    const late = await approveIntent({ intentId: intent.id, via: "telegram", nonce });
    expect(late).toMatchObject({ ok: false, reason: "already_decided" });
    expect(t.telegram.current(1)).toBe("Rejected on web. Nothing was paid.");
  });

  test("Telegram needs a valid signed token; the token is single use", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    const { intent, nonce } = await pendingSpotify(t);
    expect(await approveIntent({ intentId: intent.id, via: "telegram", nonce: "AAAAAAAAAAAAAAAA" })).toMatchObject({ ok: false, reason: "invalid_token" });
    expect(await approveIntent({ intentId: intent.id, via: "telegram" })).toMatchObject({ ok: false, reason: "invalid_token" });
    expect((await approveIntent({ intentId: intent.id, via: "telegram", nonce })).ok).toBe(true);
    expect((await approveIntent({ intentId: intent.id, via: "telegram", nonce })).ok).toBe(false);
  });

  test("approval is blocked while paused", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    const { intent } = await pendingSpotify(t);
    await setPaused(true, "test");
    expect(await approveIntent({ intentId: intent.id, via: "web" })).toMatchObject({ ok: false, reason: "paused" });
  });

  test("expired intents cannot be approved", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    const { intent } = await pendingSpotify(t);
    await t.db.update(paymentIntents).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(paymentIntents.id, intent.id));
    expect(await approveIntent({ intentId: intent.id, via: "web" })).toMatchObject({ ok: false, reason: "expired" });
  });

  test("over cap needs a second confirm", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    await t.db.update(settings).set({ perBillCapKobo: 100_000 });
    const { intent } = await pendingSpotify(t);
    expect(intent.riskFlags).toContain("over_cap");
    expect(t.telegram.messages[0]!.text).toContain("Over your ₦1,000 cap.");
    expect(await approveIntent({ intentId: intent.id, via: "web" })).toMatchObject({ ok: false, reason: "needs_over_cap_confirm" });
    expect((await approveIntent({ intentId: intent.id, via: "web", confirmOverCap: true })).ok).toBe(true);
    await drain();
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("paid");
  });
});

describe("executor guards", () => {
  test("refuses a pending (unapproved) intent and never calls Paystack", async () => {
    const ps = new FakePaystack(() => ({ kind: "success", reference: "x", amountKobo: 290_000, currency: "NGN" }));
    t = await setupTestDb({ paystack: ps });
    const { intent } = await pendingSpotify(t);
    expect(await executePayment(intent.id, 1)).toBe("refused");
    expect(ps.charges).toHaveLength(0);
  });

  test("the test-mode lock refuses live keys", () => {
    expect(() => assertTestKey("sk_live_abc")).toThrow(/not sk_test_/);
    expect(() => new HttpPaystack("sk_live_abc")).toThrow();
    vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_live_abc");
    setPaystack(undefined);
    expect(() => getPaystack()).toThrow();
  });

  test("a monthly cap breach that the owner did not see is refused", async () => {
    const ps = new FakePaystack(() => ({ kind: "success", reference: "x", amountKobo: 290_000, currency: "NGN" }));
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    await t.db.update(settings).set({ monthlyCapKobo: 1000 });
    await drain();
    const [row] = await t.db.select().from(paymentIntents);
    expect(row!.status).toBe("failed");
    expect(row!.lastError).toBe("cap_exceeded_not_confirmed");
    expect(ps.charges).toHaveLength(0);
  });

  test("the kill switch stops payment jobs; they stay queued", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    await setPaused(true, "telegram");
    expect(await runOnce()).toBe("paused");
    const [job] = await t.db.select().from(jobs).where(eq(jobs.kind, "payment.execute"));
    expect(job!.status).toBe("queued");
    expect((await t.db.select().from(events)).map((e) => e.type)).toContain("run.skipped_paused");
    await setPaused(false, "web");
    await drain();
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("paid");
  });
});

describe("happy path and retries", () => {
  test("approve -> charge -> paid, bill advanced, Telegram edited to Paid", async () => {
    const ps = new FakePaystack((ref) => ({ kind: "success", reference: ref, amountKobo: 290_000, currency: "NGN" }));
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent, nonce } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "telegram", nonce });
    await drain();
    const [paid] = await t.db.select().from(paymentIntents);
    expect(paid!.status).toBe("paid");
    expect(paid!.paystackRef).toBe(referenceFor(intent.id, 1));
    expect(ps.charges).toEqual([referenceFor(intent.id, 1)]);
    const [bill] = await t.db.select().from(bills).where(eq(bills.id, "spotify"));
    expect(bill!.nextDue).toBe(addDays(intent.dueDate!, 30));
    expect(t.telegram.current(1)).toBe(`Paid: Spotify Premium ₦2,900. Ref ${referenceFor(intent.id, 1)}.`);
    // The webhook then confirms, idempotently.
    await handlePaystackEvent({ event: "charge.success", data: { reference: paid!.paystackRef!, amount: 290_000, currency: "NGN", domain: "test" } });
    await handlePaystackEvent({ event: "charge.success", data: { reference: paid!.paystackRef!, amount: 290_000, currency: "NGN", domain: "test" } });
    const [confirmed] = await t.db.select().from(paymentIntents);
    expect(confirmed!.webhookConfirmedAt).not.toBeNull();
    const [bill2] = await t.db.select().from(bills).where(eq(bills.id, "spotify"));
    expect(bill2!.nextDue).toBe(bill!.nextDue);
  });

  test("declines retry at +1 and +2 minutes, then fail and flag", async () => {
    const ps = new FakePaystack(() => ({ kind: "declined", message: "Declined" }));
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });

    await drain();
    let [row] = await t.db.select().from(paymentIntents);
    expect(row!.status).toBe("retry_wait");
    let [next] = await t.db.select().from(jobs).where(eq(jobs.dedupeKey, `pay:${intent.id}:2`));
    expect(next!.runAt.getTime() - Date.now()).toBeGreaterThan(55_000);
    expect(next!.runAt.getTime() - Date.now()).toBeLessThan(65_000);
    expect(t.telegram.current(1)).toMatch(/Retrying in 1 minute \(attempt 2 of 3\)/);

    await makeJobsDue(t);
    await drain();
    [row] = await t.db.select().from(paymentIntents);
    expect(row!.status).toBe("retry_wait");
    [next] = await t.db.select().from(jobs).where(eq(jobs.dedupeKey, `pay:${intent.id}:3`));
    expect(next).toBeDefined();

    await makeJobsDue(t);
    await drain();
    [row] = await t.db.select().from(paymentIntents);
    expect(row!.status).toBe("failed");
    expect(row!.attempts).toBe(3);
    expect(ps.charges).toEqual([1, 2, 3].map((a) => referenceFor(intent.id, a)));
    expect(t.telegram.current(1)).toBe("Payment failed 3 times for Spotify Premium. Stopped retrying. Check dashboard.");
    const flags = (await t.db.select().from(events).where(eq(events.type, "flag.raised"))).map((e) => (e.payload as { riskFlags: string[] }).riskFlags);
    expect(flags).toContainEqual(["payment_failed_3x"]);
  });

  test("simulate decline (dev switch) drives the same retry path", async () => {
    t = await setupTestDb({ paystack: new SimulatedPaystack() });
    await t.db.update(settings).set({ simulateDeclineBillId: "spotify" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    for (let i = 0; i < 3; i++) {
      await makeJobsDue(t);
      await drain();
    }
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("failed");
  });

  test("a pause during retry_wait stops the chain", async () => {
    const ps = new FakePaystack(() => ({ kind: "declined", message: "Declined" }));
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    await drain();
    await setPaused(true, "telegram");
    await makeJobsDue(t);
    await drain();
    expect(ps.charges).toHaveLength(1);
  });

  test("unknown outcome is verified, never resent; success on verify settles without a second charge", async () => {
    const ps = new FakePaystack(
      () => ({ kind: "unknown", message: "network: timeout" }),
      () => ({ kind: "success", amountKobo: 290_000, currency: "NGN" }),
    );
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    await drain();
    expect(ps.charges).toHaveLength(1);
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("paid");
  });

  test("unknown outcome that verify says never happened goes to the retry path", async () => {
    let n = 0;
    const ps = new FakePaystack(
      (ref) => (++n === 1 ? { kind: "unknown", message: "http 502" } : { kind: "success", reference: ref, amountKobo: 290_000, currency: "NGN" }),
      () => ({ kind: "not_found" }),
    );
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    await drain();
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("retry_wait");
    await makeJobsDue(t);
    await drain();
    expect(ps.charges).toEqual([referenceFor(intent.id, 1), referenceFor(intent.id, 2)]);
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("paid");
  });

  test("still-pending outcome keeps checking and never retries the charge", async () => {
    const ps = new FakePaystack(() => ({ kind: "unknown", message: "status pending" }), () => ({ kind: "pending" }));
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    for (let i = 0; i < 12; i++) {
      await makeJobsDue(t);
      await drain();
    }
    expect(ps.charges).toHaveLength(1);
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("charging");
  });
});

describe("webhook", () => {
  test("signature is HMAC-SHA512 of the raw body", () => {
    const body = JSON.stringify({ event: "charge.success" });
    const secret = "sk_test_secret";
    expect(verifyPaystackSignature(body, hmac("sha512", secret, body), secret)).toBe(true);
    expect(verifyPaystackSignature(body + " ", hmac("sha512", secret, body), secret)).toBe(false);
    expect(verifyPaystackSignature(body, null, secret)).toBe(false);
    expect(verifyPaystackSignature(body, "00", secret)).toBe(false);
  });

  test("an amount mismatch on the webhook does not settle", async () => {
    const ps = new FakePaystack(() => ({ kind: "unknown", message: "timeout" }), () => ({ kind: "pending" }));
    t = await setupTestDb({ paystack: ps });
    await t.db.update(settings).set({ paystackAuthCode: "AUTH_test" });
    const { intent } = await pendingSpotify(t);
    await approveIntent({ intentId: intent.id, via: "web" });
    await drain();
    await handlePaystackEvent({ event: "charge.success", data: { reference: referenceFor(intent.id, 1), amount: 1, currency: "NGN", domain: "test" } });
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("charging");
    await handlePaystackEvent({ event: "charge.success", data: { reference: referenceFor(intent.id, 1), amount: 290_000, currency: "NGN", domain: "test" } });
    expect((await t.db.select().from(paymentIntents))[0]!.status).toBe("paid");
  });
});
