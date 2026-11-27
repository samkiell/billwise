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
