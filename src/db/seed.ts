import { sql } from "drizzle-orm";
import type { Db } from "./client";
import { billEvents, bills, heartbeat, settings } from "./schema";
import { addDays, todayWAT } from "@/lib/format";
import { DEFAULT_MONTHLY_CAP_KOBO, DEFAULT_PER_BILL_CAP_KOBO } from "@/lib/settings";

/** The four tracked bills (D1). The owner adds bills; Billwise never does. */
export function seedBills(today = todayWAT()) {
  const demoDomain = process.env.DEMO_SENDER_DOMAIN?.trim().toLowerCase();
  return [
    {
      id: "spotify",
      provider: "Spotify",
      plan: "Premium",
      expectedAmountKobo: 290_000,
      cycleDays: 30,
      nextDue: addDays(today, 6),
      accountRef: "****4081",
      senders: ["spotify.com", ...(demoDomain ? [demoDomain] : [])],
    },
    {
      id: "netflix",
      provider: "Netflix",
      plan: "Standard",
      expectedAmountKobo: 440_000,
      cycleDays: 30,
      nextDue: addDays(today, 12),
      accountRef: "****4081",
      senders: ["netflix.com"],
    },
    {
      id: "dstv",
      provider: "MultiChoice",
      plan: "GOtv Supa",
      expectedAmountKobo: 960_000,
      cycleDays: 30,
      nextDue: addDays(today, 9),
      accountRef: "7023456789",
      senders: ["dstv.com", "gotvafrica.com", "multichoice.com", "multichoice.com.ng"],
    },
    {
      id: "data",
      provider: "MTN",
      plan: "20GB monthly",
      expectedAmountKobo: 500_000,
      cycleDays: 30,
      nextDue: addDays(today, 2),
      accountRef: "08030000000",
      senders: ["mtn.ng", "mtnonline.com", "mtn.com"],
    },
  ];
}

/** Idempotent seed: four bills, the settings row, the heartbeat row, and 90 days of Spotify, Netflix and GOtv history. */
export async function seedDatabase(db: Db, opts: { history?: boolean } = {}) {
  const today = todayWAT();
  for (const b of seedBills(today)) {
    await db
      .insert(bills)
      .values({ ...b, currency: "NGN", active: true })
      .onConflictDoUpdate({
        target: bills.id,
        set: { senders: b.senders, provider: b.provider },
      });
  }
  await db
    .insert(settings)
    .values({ id: 1, perBillCapKobo: DEFAULT_PER_BILL_CAP_KOBO, monthlyCapKobo: DEFAULT_MONTHLY_CAP_KOBO })
    .onConflictDoNothing();
  await db
    .insert(heartbeat)
    .values({ id: 1, at: new Date(0), integrations: {} })
    .onConflictDoNothing();

  if (opts.history !== false) {
    const hist: { bill: string; amount: number; subject: string; from: string }[] = [
      { bill: "spotify", amount: 290_000, subject: "Your Spotify Premium receipt", from: "Spotify <no-reply@spotify.com>" },
      { bill: "netflix", amount: 440_000, subject: "Your Netflix payment receipt", from: "Netflix <info@account.netflix.com>" },
      { bill: "dstv", amount: 960_000, subject: "GOtv payment received", from: "GOtv <noreply@gotvafrica.com>" },
    ];
    for (const h of hist) {
      for (const monthsAgo of [3, 2, 1]) {
        const date = addDays(today, -30 * monthsAgo + 6);
        await db
          .insert(billEvents)
          .values({
            billId: h.bill,
            gmailMessageId: `seed:${h.bill}:${monthsAgo}`,
            source: "seed",
            fromAddr: h.from,
            subject: h.subject,
            receivedAt: new Date(date + "T09:00:00+01:00"),
            classification: "normal",
            outcome: "update_bill",
            amountKobo: h.amount,
            riskFlags: [],
            snippet: `Seeded history: paid on ${date}`,
            extracted: { kind: "receipt", amount_kobo: h.amount, due_date: date, seeded: true },
          })
          .onConflictDoNothing();
      }
    }
  }
  await db.execute(sql`select 1`);
}
