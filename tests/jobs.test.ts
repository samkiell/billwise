import { afterEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { analyze } from "@/agent/engine";
import type { Extraction } from "@/agent/extract";
import { billEvents, bills, events, jobs, paymentIntents, settings, type Bill } from "@/db/schema";
import { resetDemo } from "@/lib/demo-reset";
import { setPaused } from "@/lib/settings";
import { drain, runOnce } from "@/jobs/runner";
import { queueFixture } from "@/web/demo";
import { setupTestDb, type TestEnv } from "./helpers";

let t: TestEnv | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

describe("fixture email queue ingestion (worker path, not processEmail directly)", () => {
  test("a queued fixture job is claimed by the runner and processed end to end", async () => {
    t = await setupTestDb();
    const r = await queueFixture("spotify-renewal-same");
    expect(r.queued).toBe(true);
    expect(r.paused).toBe(false);
    expect(r.jobId).not.toBeNull();

    const [queued] = await t.db.select().from(jobs).where(eq(jobs.id, r.jobId!));
    expect(queued!.kind).toBe("email.process");
    expect(queued!.status).toBe("queued");

    expect(await runOnce()).toBe("ran");

    const [done] = await t.db.select().from(jobs).where(eq(jobs.id, r.jobId!));
    expect(done!.status).toBe("done");
    expect(done!.tries).toBe(1);
    const intents = await t.db.select().from(paymentIntents);
    expect(intents).toHaveLength(1);
    expect(intents[0]!.status).toBe("pending");
    const types = (await t.db.select().from(events)).map((e) => e.type);
    expect(types).toContain("demo.fixture_sent");
    expect(types).toContain("email.received");
    expect(types).toContain("intent.created");
  });

  test("while paused the job stays queued and is reported as paused, then runs after resume", async () => {
    t = await setupTestDb();
    await setPaused(true, "test");
    const r = await queueFixture("spotify-renewal-same");
    expect(r.queued).toBe(true);
    expect(r.paused).toBe(true);

    expect(await runOnce()).toBe("paused");
    const [still] = await t.db.select().from(jobs).where(eq(jobs.id, r.jobId!));
    expect(still!.status).toBe("queued");
    expect(still!.tries).toBe(0);
    expect(await t.db.select().from(paymentIntents)).toHaveLength(0);

    await setPaused(false, "test");
    expect(await drain()).toBe(1);
    const [done] = await t.db.select().from(jobs).where(eq(jobs.id, r.jobId!));
    expect(done!.status).toBe("done");
    expect(await t.db.select().from(paymentIntents)).toHaveLength(1);
  });
});

describe("demo reset", () => {
  test("clears intents, non-seed events and jobs, restores seed bills, unpauses, keeps audit", async () => {
    t = await setupTestDb();
    await queueFixture("spotify-renewal-same");
    await drain();
    expect(await t.db.select().from(paymentIntents)).toHaveLength(1);
    await t.db.update(bills).set({ expectedAmountKobo: 1, lastPaidAt: new Date(), capKobo: 1, active: false }).where(eq(bills.id, "spotify"));
    await setPaused(true, "test");
    const auditBefore = (await t.db.select().from(events)).length;
    const seedEvents = (await t.db.select().from(billEvents).where(eq(billEvents.source, "seed"))).length;
    expect(seedEvents).toBeGreaterThan(0);

    const r = await resetDemo(t.db);
    expect(r.intents).toBe(1);
    expect(r.jobs).toBe(1);
    expect(r.billEvents).toBeGreaterThan(0);

    expect(await t.db.select().from(paymentIntents)).toHaveLength(0);
    expect(await t.db.select().from(jobs)).toHaveLength(0);
    const remaining = await t.db.select().from(billEvents);
    expect(remaining).toHaveLength(seedEvents);
    expect(remaining.every((e) => e.source === "seed")).toBe(true);
    const [spotify] = await t.db.select().from(bills).where(eq(bills.id, "spotify"));
    expect(spotify!.expectedAmountKobo).toBe(290_000);
    expect(spotify!.lastPaidAt).toBeNull();
    expect(spotify!.capKobo).toBeNull();
    expect(spotify!.active).toBe(true);
    const [s] = await t.db.select().from(settings).where(eq(settings.id, 1));
    expect(s!.agentPaused).toBe(false);
    const audit = await t.db.select().from(events);
    expect(audit.length).toBeGreaterThan(auditBefore);
    expect(audit.map((e) => e.type)).toContain("demo.reset");
  });
});

describe("engine accountRefCheck", () => {
  const bill = (accountRef: string | null): Bill => ({
    id: "spotify",
    provider: "Spotify",
    plan: "Premium",
    expectedAmountKobo: 290_000,
    currency: "NGN",
    cycleDays: 30,
    nextDue: "2026-12-31",
    lastPaidAt: null,
    accountRef,
    senders: ["spotify.com"],
    capKobo: null,
    active: true,
  });
  const extraction = (account_ref: string | null): Extraction => ({
    kind: "renewal_notice",
    provider: "spotify",
    plan: "Premium",
    amount_kobo: 290_000,
    currency: "NGN",
    due_date: "2026-12-31",
    account_ref,
    is_billing_email: true,
    confidence: 0.95,
    suspicious_signals: [],
    payment_instructions_present: false,
    unverified: [],
    extractor: "heuristic",
  });
  const run = (stored: string | null, seen: string | null) =>
    analyze({ extraction: extraction(seen), from: "Spotify <no-reply@spotify.com>", bills: [bill(stored)], openCycleKeys: new Set() });

  test("match, differs, not_in_email and none_on_file", () => {
    expect(run("****4081", "card ending 4081").accountRefCheck).toBe("match");
    const differs = run("****4081", "card ending 9999");
    expect(differs.accountRefCheck).toBe("differs");
    expect(differs.riskFlags).toContain("payment_details_changed");
    expect(run("****4081", null).accountRefCheck).toBe("not_in_email");
    expect(run(null, "card ending 4081").accountRefCheck).toBe("none_on_file");
  });
});
