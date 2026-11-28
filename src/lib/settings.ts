import { eq } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/db/client";
import { settings, type Settings } from "@/db/schema";
import { logEvent } from "./audit";

export const DEFAULT_PER_BILL_CAP_KOBO = 2_500_000; // ₦25,000
export const DEFAULT_MONTHLY_CAP_KOBO = 6_000_000; // ₦60,000

export async function getSettings(db: DbOrTx = getDb()): Promise<Settings> {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  if (row) return row;
  const [created] = await db
    .insert(settings)
    .values({ id: 1, perBillCapKobo: DEFAULT_PER_BILL_CAP_KOBO, monthlyCapKobo: DEFAULT_MONTHLY_CAP_KOBO })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await db.select().from(settings).where(eq(settings.id, 1));
  return again!;
}

export async function isPaused(db: DbOrTx = getDb()): Promise<boolean> {
  return (await getSettings(db)).agentPaused;
}

/** The kill switch. Takes effect on the next job the worker claims. */
export async function setPaused(paused: boolean, via: string, db: DbOrTx = getDb()): Promise<void> {
  await getSettings(db);
  await db
    .update(settings)
    .set({ agentPaused: paused, pausedAt: paused ? new Date() : null })
    .where(eq(settings.id, 1));
  await logEvent(paused ? "agent.paused" : "agent.resumed", "owner", null, { via }, db);
}

export async function updateSettings(patch: Partial<Omit<Settings, "id">>, db: DbOrTx = getDb()) {
  await getSettings(db);
  await db.update(settings).set(patch).where(eq(settings.id, 1));
}
