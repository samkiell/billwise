import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bills, events, paymentIntents } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { addDays, naira, providerNames, shortDate, todayWAT } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { DIGEST_PROMPT } from "@/prompts";
import { monthSpentKobo } from "@/approvals/intents";
import { getNotifier } from "@/telegram/notifier";
import { templates } from "@/telegram/messages";
import { getModelClient } from "./model";
import { sanitizeReason } from "./flag-reason";

/** Mark pending intents past expires_at as expired and edit their Telegram message. */
export async function expireIntents(): Promise<number> {
  const db = getDb();
  const expired = await db
    .update(paymentIntents)
    .set({ status: "expired", decidedAt: new Date() })
    .where(and(eq(paymentIntents.status, "pending"), lte(paymentIntents.expiresAt, sql`now()`)))
    .returning();
  for (const intent of expired) {
    await logEvent("intent.expired", "system", intent.id, { billId: intent.billId, amountKobo: intent.amountKobo });
    if (intent.telegramMessageId) {
      try {
        await getNotifier().edit(intent.telegramMessageId, templates.expired());
      } catch (err) {
        await logEvent("telegram.error", "system", intent.id, { op: "edit", error: String(err).slice(0, 300) });
      }
    }
  }
  return expired.length;
}

export type DigestData = {
  paid: { bill: string; amount: string }[];
  due_next_7_days: { bill: string; amount: string; due: string }[];
  flagged_count: number;
  month_spent: string;
  month_cap: string;
};

export async function buildDigest(now = new Date()): Promise<{ data: DigestData; text: string }> {
  const db = getDb();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const today = todayWAT(now);
  const paid = await db
    .select()
    .from(paymentIntents)
    .where(and(eq(paymentIntents.status, "paid"), gte(paymentIntents.paidAt, weekAgo)))
    .orderBy(desc(paymentIntents.paidAt));
  const due = await db
    .select()
    .from(bills)
    .where(and(eq(bills.active, true), gte(bills.nextDue, today), lte(bills.nextDue, addDays(today, 7))))
    .orderBy(bills.nextDue);
  const flagged = await db
    .select({ id: events.id })
    .from(events)
    .where(and(inArray(events.type, ["flag.raised"]), gte(events.createdAt, weekAgo)));
  const s = await getSettings(db);
  const spent = await monthSpentKobo(db);
  const data: DigestData = {
    paid: paid.map((p) => ({ bill: providerNames[p.billId] ?? p.billId, amount: naira(p.amountKobo) })),
    due_next_7_days: due.map((b) => ({ bill: providerNames[b.id] ?? b.id, amount: naira(b.expectedAmountKobo), due: shortDate(b.nextDue) })),
    flagged_count: flagged.length,
    month_spent: naira(spent),
    month_cap: naira(s.monthlyCapKobo),
  };

  let summary = `${data.paid.length} paid this week, ${data.due_next_7_days.length} due in the next 7 days, ${data.flagged_count} flagged.`;
  const client = getModelClient();
  if (client) {
    try {
      const out = await client.complete({ system: DIGEST_PROMPT + JSON.stringify(data), user: "Write the sentence.", json: false, maxTokens: 80 });
      const clean = sanitizeReason(out);
      if (clean.length > 10) summary = clean;
    } catch {
      /* code summary stands */
    }
  }
  const lines = [
    "Billwise weekly",
    summary,
    `Paid: ${data.paid.length ? data.paid.map((p) => `${p.bill} ${p.amount}`).join(", ") : "nothing"}`,
    `Due next 7 days: ${data.due_next_7_days.length ? data.due_next_7_days.map((d) => `${d.bill} ${d.amount} (${d.due})`).join(", ") : "nothing"}`,
    `Flagged: ${data.flagged_count}${data.flagged_count ? " (open dashboard)" : ""}`,
    `Month: ${data.month_spent} of ${data.month_cap}`,
  ];
  return { data, text: lines.join("\n") };
}

export async function sendDigest(trigger: "weekly" | "command"): Promise<string> {
  const { data, text } = await buildDigest();
  const notifier = getNotifier();
  const messageId = await notifier.send(text).catch(() => null);
  await logEvent("digest.sent", "agent", null, { trigger, data, channel: notifier.kind, messageId });
  return text;
}
