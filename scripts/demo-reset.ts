/**
 * pnpm demo:reset --yes
 * Clears payment intents, non-seed bill events and jobs, resets bills to seed values, and
 * unpauses. The audit trail is append-only and is kept; a demo.reset event marks the reset.
 * Keeps settings such as caps, the Gmail connection and the Paystack test card.
 */
import { ne, sql } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { billEvents, bills, jobs, paymentIntents } from "@/db/schema";
import { seedBills, seedDatabase } from "@/db/seed";
import { logEvent } from "@/lib/audit";
import { updateSettings } from "@/lib/settings";

if (!process.argv.includes("--yes")) {
  console.log("This deletes all payment intents, non-seed bill events and jobs. Run: pnpm demo:reset --yes");
  process.exit(1);
}
const db = getDb();
const intents = await db.delete(paymentIntents).returning({ id: paymentIntents.id });
const evs = await db.delete(billEvents).where(ne(billEvents.source, "seed")).returning({ id: billEvents.id });
const js = await db.delete(jobs).returning({ id: jobs.id });
for (const b of seedBills()) {
  await db
    .update(bills)
    .set({ expectedAmountKobo: b.expectedAmountKobo, nextDue: b.nextDue, accountRef: b.accountRef, plan: b.plan, lastPaidAt: null, capKobo: null, active: true })
    .where(sql`${bills.id} = ${b.id}`);
}
await seedDatabase(db);
await updateSettings({ agentPaused: false, pausedAt: null, simulateDeclineBillId: null });
await logEvent("demo.reset", "owner", null, { intents: intents.length, billEvents: evs.length, jobs: js.length });
console.log(`Reset: ${intents.length} intents, ${evs.length} bill events, ${js.length} jobs removed. Bills back to seed values. Audit trail kept.`);
await closeDb();
