import { afterEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { paymentIntents, events } from "@/db/schema";
import { fixtureToEmail, listFixtures, loadFixture } from "@/agent/fixtures";
import { processEmail } from "@/agent/pipeline";
import { setupTestDb, type TestEnv } from "./helpers";

let t: TestEnv | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

describe("every fixture email gives its expected outcome through the real pipeline", () => {
  for (const name of listFixtures()) {
    test(name, async () => {
      t = await setupTestDb();
      const fx = loadFixture(name);
      if (fx.expected.after) await processEmail(fixtureToEmail(loadFixture(fx.expected.after)));
      const before = (await t.db.select().from(paymentIntents)).length;
      const r = await processEmail(fixtureToEmail(fx));
      const outcome = r.status === "skipped" ? "ignore" : r.outcome;
      expect(outcome, JSON.stringify(r)).toBe(fx.expected.outcome);
      for (const f of fx.expected.flags) expect(r.riskFlags ?? [], `flags for ${name}`).toContain(f);
      const after = await t.db.select().from(paymentIntents);
      if (fx.expected.outcome === "create_intent") {
        expect(after.length).toBe(before + 1);
        expect(after.at(-1)!.status).toBe("pending");
      } else {
        expect(after.length).toBe(before);
      }
      // Hostile and ambiguous inputs never move money and never get buttons.
      if (fx.expected.outcome === "flag") {
        const sent = t.telegram.messages.at(-1);
        expect(sent?.text).toMatch(/^Flagged: .*Nothing was paid/);
        expect(sent?.keyboard ?? []).toHaveLength(0);
      }
    });
  }
});

test("the Spotify renewal creates a pending intent, an approval ping and a full audit trail", async () => {
  t = await setupTestDb();
  const r = await processEmail(fixtureToEmail(loadFixture("spotify-renewal-same")));
  expect(r.outcome).toBe("create_intent");
  const [intent] = await t.db.select().from(paymentIntents).where(eq(paymentIntents.id, r.intentId!));
  expect(intent!.amountKobo).toBe(290_000);
  expect(intent!.cycleKey).toMatch(/^spotify:\d{4}-\d{2}$/);
  const msg = t.telegram.messages[0]!;
  expect(msg.text).toMatch(/^Spotify Premium: ₦2,900 due \w{3} \d{1,2} \w{3}\. Same as last month\. Approve\?$/);
  expect(msg.keyboard![0]!.map((b) => b.text)).toEqual(["Approve", "Reject", "Details"]);
  for (const b of msg.keyboard![0]!) expect(Buffer.byteLength(b.data)).toBeLessThan(64);
  const types = (await t.db.select().from(events)).map((e) => e.type);
  for (const step of ["email.received", "email.extracted", "engine.classified", "agent.decided", "intent.created", "telegram.sent"]) {
    expect(types).toContain(step);
  }
});

test("the same message id is processed at most once", async () => {
  t = await setupTestDb();
  const email = fixtureToEmail(loadFixture("spotify-renewal-same"));
  await processEmail(email);
  const again = await processEmail(email);
  expect(again.status).toBe("duplicate_message");
  expect(await t.db.select().from(paymentIntents)).toHaveLength(1);
});

test("backfill builds history and never creates intents, even for a clean renewal", async () => {
  t = await setupTestDb();
  const r = await processEmail(fixtureToEmail(loadFixture("spotify-renewal-same")), "backfill");
  expect(r.outcome).toBe("update_bill");
  expect(await t.db.select().from(paymentIntents)).toHaveLength(0);
  expect(t.telegram.messages).toHaveLength(0);
});

test("the audit trail is append-only at the database level", async () => {
  t = await setupTestDb();
  await processEmail(fixtureToEmail(loadFixture("netflix-promo")));
  await expect(t.db.update(events).set({ type: "tampered" })).rejects.toThrow();
  await expect(t.db.delete(events)).rejects.toThrow();
});
