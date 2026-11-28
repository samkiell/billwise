import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, notInArray, sql, count } from "drizzle-orm";
import { getDb } from "@/db/client";
import { billEvents, bills, events, jobs, paymentIntents } from "@/db/schema";
import { env } from "@/lib/env";
import { ageSeconds, addDays, todayWAT } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { monthSpentKobo } from "@/approvals/intents";
import { readHeartbeat } from "@/monitor/heartbeat";

export async function statusSnapshot() {
  const db = getDb();
  const [s, hb] = await Promise.all([getSettings(db), readHeartbeat()]);
  const queued = await db
    .select({ id: jobs.id, kind: jobs.kind, runAt: jobs.runAt, tries: jobs.tries })
    .from(jobs)
    .where(eq(jobs.status, "queued"))
    .orderBy(asc(jobs.runAt))
    .limit(8);
  const [dead] = await db.select({ n: count() }).from(jobs).where(eq(jobs.status, "dead"));
  const [lastFailed] = await db
    .select({ kind: jobs.kind, lastError: jobs.lastError, runAt: jobs.runAt })
    .from(jobs)
    .where(and(isNotNull(jobs.lastError)))
    .orderBy(desc(jobs.id))
    .limit(1);
  const [lastSkip] = await db
    .select({ at: events.createdAt, payload: events.payload })
    .from(events)
    .where(eq(events.type, "run.skipped_paused"))
    .orderBy(desc(events.id))
    .limit(1);
  return {
    now: new Date().toISOString(),
    paused: s.agentPaused,
    pausedAt: s.pausedAt,
    inbox: env.inboxSource,
    gmailEmail: s.gmailEmail,
    gmailConnected: Boolean(s.gmailRefreshTokenEnc),
    watchExpiresAt: s.gmailWatchExpiresAt,
    simulateDeclineBillId: s.simulateDeclineBillId,
    cardLast4: s.paystackCardLast4,
    heartbeat: hb
      ? {
          at: hb.at,
          ageSeconds: hb.at.getTime() === 0 ? null : ageSeconds(hb.at),
          lastPollAt: hb.lastPollAt,
          lastPushAt: hb.lastPushAt,
          queueDepth: hb.queueDepth,
          integrations: hb.integrations,
          lastError: hb.lastError,
        }
      : null,
    queued,
    deadJobs: Number(dead?.n ?? 0),
    lastJobError: lastFailed ?? null,
    lastSkippedPaused: lastSkip ?? null,
  };
}
export type StatusSnapshot = Awaited<ReturnType<typeof statusSnapshot>>;

export async function overview() {
  const db = getDb();
  const s = await getSettings(db);
  const spent = await monthSpentKobo(db);
  const today = todayWAT();
  const nextDue = await db
    .select()
    .from(bills)
    .where(and(eq(bills.active, true), isNotNull(bills.nextDue)))
    .orderBy(asc(bills.nextDue))
    .limit(3);
  const pending = await pendingIntents();
  const latest = await db.select().from(events).orderBy(desc(events.id)).limit(5);
  const [flagged] = await db
    .select({ n: count() })
    .from(events)
    .where(and(eq(events.type, "flag.raised"), gte(events.createdAt, new Date(Date.now() - 7 * 86_400_000))));
  return {
    paused: s.agentPaused,
    spentKobo: spent,
    monthlyCapKobo: s.monthlyCapKobo,
    perBillCapKobo: s.perBillCapKobo,
    nextDue,
    pending,
    latest,
    flaggedThisWeek: Number(flagged?.n ?? 0),
    today,
    weekEnd: addDays(today, 7),
  };
}

async function pendingIntents() {
  return getDb()
    .select({ intent: paymentIntents, bill: bills, event: billEvents })
    .from(paymentIntents)
    .innerJoin(bills, eq(bills.id, paymentIntents.billId))
    .leftJoin(billEvents, eq(billEvents.id, paymentIntents.billEventId))
    .where(eq(paymentIntents.status, "pending"))
    .orderBy(asc(paymentIntents.expiresAt));
}

export async function approvals() {
  const db = getDb();
  const pending = await pendingIntents();
  const decided = await db
    .select({ intent: paymentIntents, bill: bills, event: billEvents })
    .from(paymentIntents)
    .innerJoin(bills, eq(bills.id, paymentIntents.billId))
    .leftJoin(billEvents, eq(billEvents.id, paymentIntents.billEventId))
    .where(notInArray(paymentIntents.status, ["pending"]))
    .orderBy(desc(paymentIntents.createdAt))
    .limit(50);
  const flagged = await db
    .select()
    .from(billEvents)
    .where(eq(billEvents.outcome, "flag"))
    .orderBy(desc(billEvents.createdAt))
    .limit(20);
  return { pending, decided, flagged, paused: (await getSettings(db)).agentPaused };
}

export async function billsPage() {
  const db = getDb();
  const all = await db.select().from(bills).orderBy(asc(bills.id));
  const since = new Date(Date.now() - 90 * 86_400_000);
  const history = await db
    .select({
      billId: billEvents.billId,
      amountKobo: billEvents.amountKobo,
      outcome: billEvents.outcome,
      riskFlags: billEvents.riskFlags,
      at: sql<Date>`coalesce(${billEvents.receivedAt}, ${billEvents.createdAt})`,
      source: billEvents.source,
    })
    .from(billEvents)
    .where(and(isNotNull(billEvents.billId), gte(sql`coalesce(${billEvents.receivedAt}, ${billEvents.createdAt})`, since)))
    .orderBy(asc(sql`coalesce(${billEvents.receivedAt}, ${billEvents.createdAt})`));
  const paid = await db
    .select({ billId: paymentIntents.billId, amountKobo: paymentIntents.amountKobo, paidAt: paymentIntents.paidAt })
    .from(paymentIntents)
    .where(and(eq(paymentIntents.status, "paid"), gte(paymentIntents.paidAt, since)));
  const s = await getSettings(db);
  return {
    bills: all.map((b) => ({
      ...b,
      history: [
        ...history.filter((h) => h.billId === b.id).map((h) => ({ at: new Date(h.at), amountKobo: h.amountKobo, kind: h.outcome === "flag" ? "flag" : h.source === "seed" || h.outcome === "update_bill" ? "history" : "notice" })),
        ...paid.filter((p) => p.billId === b.id).map((p) => ({ at: p.paidAt!, amountKobo: p.amountKobo, kind: "paid" })),
      ].sort((x, y) => x.at.getTime() - y.at.getTime()),
    })),
    perBillCapKobo: s.perBillCapKobo,
    now: Date.now(),
  };
}

export async function auditEvents(f: { type?: string; bill?: string; subject?: string; limit?: number }) {
  const db = getDb();
  const conds = [];
  if (f.type) conds.push(sql`${events.type} like ${f.type.replace(/[%_]/g, "") + "%"}`);
  if (f.subject) {
    // A bill event id also pulls in every event for its email message (the full trail behind a flag).
    const subjects = [f.subject];
    if (/^[0-9a-f-]{36}$/.test(f.subject)) {
      const [be] = await db.select({ msg: billEvents.gmailMessageId }).from(billEvents).where(eq(billEvents.id, f.subject));
      if (be?.msg) subjects.push(be.msg);
      const linked = await db.select({ id: paymentIntents.id }).from(paymentIntents).where(eq(paymentIntents.billEventId, f.subject));
      subjects.push(...linked.map((l) => l.id));
    }
    conds.push(inArray(events.subjectId, subjects));
  }
  if (f.bill) {
    const intentIds = (await db.select({ id: paymentIntents.id }).from(paymentIntents).where(eq(paymentIntents.billId, f.bill))).map((r) => r.id);
    conds.push(
      sql`(${events.payload}->>'billId' = ${f.bill} or ${events.subjectId} = ${f.bill}${intentIds.length ? sql` or ${inArray(events.subjectId, intentIds)}` : sql``})`,
    );
  }
  const rows = await db
    .select()
    .from(events)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(events.id))
    .limit(f.limit ?? 200);
  const types = await db.selectDistinct({ type: events.type }).from(events).orderBy(asc(events.type));
  return { rows, types: types.map((t) => t.type) };
}
