import { eq, ne } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { billEvents, bills, jobs, paymentIntents } from "@/db/schema";
import { seedBills, seedDatabase } from "@/db/seed";
import { logEvent } from "@/lib/audit";
import { updateSettings } from "@/lib/settings";

export type DemoResetResult = { intents: number; billEvents: number; jobs: number };

/**
 * Clear payment intents, non-seed bill events and jobs, reset bills to seed
 * values, and unpause. The audit trail is append-only and is kept; a
 * demo.reset event marks the reset. Settings such as caps, the Gmail
 * connection and the Paystack test card are kept.
 */
export async function resetDemo(db: Db = getDb()): Promise<DemoResetResult> {
  const intents = await db.delete(paymentIntents).returning({ id: paymentIntents.id });
  const evs = await db.delete(billEvents).where(ne(billEvents.source, "seed")).returning({ id: billEvents.id });
  const js = await db.delete(jobs).returning({ id: jobs.id });
  for (const b of seedBills()) {
    await db
      .update(bills)
      .set({ expectedAmountKobo: b.expectedAmountKobo, nextDue: b.nextDue, accountRef: b.accountRef, plan: b.plan, lastPaidAt: null, capKobo: null, active: true })
      .where(eq(bills.id, b.id));
  }
  await seedDatabase(db);
  await updateSettings({ agentPaused: false, pausedAt: null, simulateDeclineBillId: null }, db);
  const result = { intents: intents.length, billEvents: evs.length, jobs: js.length };
  await logEvent("demo.reset", "owner", null, result, db);
  return result;
}
