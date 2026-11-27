import { expect, test, vi } from "vitest";
import { fixtures } from "../lib/fixtures";
import { Store } from "../lib/store";
import { execute } from "../lib/payments";

test("fixture notices share the policy and hostile notices never create approvals", () => {
  const store = new Store(":memory:");
  for (const sample of fixtures()) {
    const result = store.ingest(sample.mail, sample.facts, "fixture");
    expect(sample.expected === "intent" ? result.outcome : result.reason).toBe(sample.expected);
  }
  expect(store.snapshot().intents).toHaveLength(1);
  expect(store.snapshot().intents[0].state).toBe("pending");
  expect(() => store.db.exec("DELETE FROM audit")).toThrow("append only");
  store.db.close();
});

test("payment needs approval, respects pause, and cannot dispatch twice", async () => {
  const store = new Store(":memory:");
  const fixture = fixtures()[0];
  store.ingest(fixture.mail, fixture.facts, "fixture");
  const [{id}] = store.snapshot().intents;
  const network = vi.spyOn(globalThis, "fetch");
  try {
    await execute(store, id);
    expect(store.snapshot().intents[0].state).toBe("pending");
    expect(store.decide(id, true, "web")).toBe(true);
    expect(store.decide(id, false, "telegram")).toBe(false);
    store.pause(true, "test");
    await execute(store, id);
    expect(store.snapshot().intents[0].state).toBe("approved");
    store.pause(false, "test");
    await Promise.all([execute(store, id), execute(store, id)]);
    expect(store.snapshot().events.filter(event => event.kind === "paid")).toHaveLength(1);
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
    store.db.close();
  }
});

test("live-format keys are blocked before dispatch", async () => {
  const store = new Store(":memory:");
  const fixture = fixtures()[0];
  store.ingest(fixture.mail, fixture.facts, "gmail");
  const [{id}] = store.snapshot().intents;
  store.decide(id, true, "web");
  const network = vi.spyOn(globalThis, "fetch");
  vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_live_example");
  vi.stubEnv("PAYSTACK_TEST_EMAIL", "sandbox@example.com");
  vi.stubEnv("PAYSTACK_AUTHORIZATION_CODE", "AUTH_example");
  try {
    await execute(store,id);
    expect(store.snapshot().intents[0].state).toBe("failed");
    expect(network).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    network.mockRestore();
    store.db.close();
  }
});

test("an unknown charge is reconciled using the old reference without resending", async () => {
  const {verifyPayment} = await import("../lib/payments");
  const store = new Store(":memory:");
  const fixture = fixtures()[0];
  store.ingest(fixture.mail, fixture.facts, "gmail");
  const [intent] = store.snapshot().intents;
  store.decide(intent.id, true, "web");
  vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_example");
  vi.stubEnv("PAYSTACK_TEST_EMAIL", "sandbox@example.com");
  vi.stubEnv("PAYSTACK_AUTHORIZATION_CODE", "AUTH_example");
  const reference = "billwise-" + intent.id.replaceAll("_", ".");
  const network = vi.spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("network timeout"))
    .mockResolvedValueOnce(Response.json({data: {reference, amount:intent.amount, domain:"test", currency:"NGN", status:"success"}}));
  try {
    await execute(store, intent.id);
    expect(store.snapshot().intents[0].state).toBe("review");
    await execute(store, intent.id);
    expect(network).toHaveBeenCalledTimes(1);
    await verifyPayment(store, intent);
    expect(network.mock.calls[1][0]).toBe("https://api.paystack.co/transaction/verify/" + reference);
    expect(store.snapshot().intents[0].state).toBe("paid");
  } finally {
    vi.unstubAllEnvs();
    network.mockRestore();
    store.db.close();
  }
});
