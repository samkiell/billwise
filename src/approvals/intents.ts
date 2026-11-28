import { randomUUID } from "node:crypto";
import { and, eq, gte, inArray, notInArray, sql, sum } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/db/client";
import { bills, paymentIntents, type Bill, type PaymentIntent } from "@/db/schema";
import { endOfDayWAT, startOfMonthWAT } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { newNonce, tokenHashFor } from "./tokens";

export const OPEN_STATUSES = ["pending", "approved", "charging", "retry_wait", "paid"] as const;
export const CLOSED_STATUSES = ["rejected", "expired", "failed"] as const;

/** Pending intents expire at the earlier of 24h or the end of the due date (WAT), but never in under 30 minutes. */
export function expiryFor(dueDate: string | null, now = new Date()): Date {
  const dayLater = now.getTime() + 24 * 3600_000;
  const dueEnd = dueDate ? endOfDayWAT(dueDate).getTime() : dayLater;
  return new Date(Math.max(Math.min(dayLater, dueEnd), now.getTime() + 30 * 60_000));
}

export async function openCycleKeys(db: DbOrTx = getDb()): Promise<Set<string>> {
  const rows = await db
    .select({ billId: paymentIntents.billId, cycleKey: paymentIntents.cycleKey })
    .from(paymentIntents)
    .where(notInArray(paymentIntents.status, [...CLOSED_STATUSES]));
  return new Set(rows.map((r) => r.cycleKey));
}

/** Spend this calendar month in WAT: paid plus charging. */
export async function monthSpentKobo(db: DbOrTx = getDb(), excludeIntentId?: string): Promise<number> {
  const conds = [
    inArray(paymentIntents.status, ["paid", "charging"]),
    gte(sql`coalesce(${paymentIntents.paidAt}, ${paymentIntents.decidedAt}, ${paymentIntents.createdAt})`, startOfMonthWAT()),
  ];
  if (excludeIntentId) conds.push(sql`${paymentIntents.id} <> ${excludeIntentId}`);
  const [row] = await db.select({ total: sum(paymentIntents.amountKobo) }).from(paymentIntents).where(and(...conds));
  return Number(row?.total ?? 0);
}

export async function capsFor(bill: Pick<Bill, "capKobo">, db: DbOrTx = getDb()) {
  const s = await getSettings(db);
  const spent = await monthSpentKobo(db);
  return {
    perBillKobo: bill.capKobo ?? s.perBillCapKobo,
    monthlyKobo: s.monthlyCapKobo,
    monthSpentKobo: spent,
    monthRemainingKobo: Math.max(0, s.monthlyCapKobo - spent),
  };
}

export type NewIntent = {
  billId: string;
  billEventId: string | null;
  cycleKey: string;
  amountKobo: number;
  currency: string;
  dueDate: string | null;
  riskFlags: string[];
  reason: string;
};

/**
 * Create a pending intent. The partial unique index one_open_per_cycle guarantees at most
 * one open intent per bill per cycle; a conflict returns null (duplicate).
 */
export async function createIntent(input: NewIntent, db: DbOrTx = getDb()): Promise<{ intent: PaymentIntent; nonce: string } | null> {
  const id = randomUUID();
  const expiresAt = expiryFor(input.dueDate);
  const nonce = newNonce();
  const [intent] = await db
    .insert(paymentIntents)
    .values({ ...input, id, status: "pending", expiresAt, tokenHash: tokenHashFor(id, expiresAt, nonce) })
    .onConflictDoNothing()
    .returning();
  return intent ? { intent, nonce } : null;
}

/** Issue a fresh nonce for a pending intent (old buttons stop working). Used by /pending. */
export async function reissueToken(intent: PaymentIntent, db: DbOrTx = getDb()): Promise<string | null> {
  const nonce = newNonce();
  const [row] = await db
    .update(paymentIntents)
    .set({ tokenHash: tokenHashFor(intent.id, intent.expiresAt, nonce) })
    .where(and(eq(paymentIntents.id, intent.id), eq(paymentIntents.status, "pending")))
    .returning({ id: paymentIntents.id });
  return row ? nonce : null;
}

export async function findIntentByPrefix(prefix: string, db: DbOrTx = getDb()): Promise<PaymentIntent | null> {
  if (!/^[0-9a-f-]{12}$/.test(prefix)) return null;
  const rows = await db
    .select()
    .from(paymentIntents)
    .where(sql`${paymentIntents.id}::text like ${prefix + "%"}`)
    .limit(2);
  return rows.length === 1 ? rows[0]! : null;
}

export async function getIntentWithBill(id: string, db: DbOrTx = getDb()) {
  const [row] = await db
    .select({ intent: paymentIntents, bill: bills })
    .from(paymentIntents)
    .innerJoin(bills, eq(bills.id, paymentIntents.billId))
    .where(eq(paymentIntents.id, id));
  return row ?? null;
}
