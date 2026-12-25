import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { billEvents, bills, paymentIntents, type Bill } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { env } from "@/lib/env";
import { addDays, providerNames, todayWAT } from "@/lib/format";
import { capsFor, createIntent, openCycleKeys } from "@/approvals/intents";
import { sendApprovalRequest, sendFlagNotice } from "@/telegram/notify";
import { analyze, cycleKeyFor, type EngineResult } from "./engine";
import { extract, type Extraction } from "./extract";
import { flagReason } from "./flag-reason";
import { prefilter } from "./prefilter";
import { proposeOutcome } from "./decide";
import { evaluatePolicy, mergeWithProposal, type FinalDecision } from "./policy";
import { emailBody, snippet } from "./text";
import type { InboundEmail, Outcome, RiskFlag } from "./types";

export type ProcessMode = "live" | "backfill";

export type ProcessResult = {
  status: "processed" | "duplicate_message" | "skipped";
  outcome?: Outcome;
  riskFlags?: string[];
  reason?: string;
  billId?: string | null;
  billEventId?: string;
  intentId?: string;
  extractor?: string;
  ms: number;
};

/**
 * One email through the whole agent: prefilter -> extract -> engine -> decide -> policy -> act.
 * Every step writes an audit event. Email text is untrusted data throughout.
 */
export async function processEmail(email: InboundEmail, mode: ProcessMode = "live"): Promise<ProcessResult> {
  const started = Date.now();
  const db = getDb();
  const ms = () => Date.now() - started;

  const [seen] = await db.select({ id: billEvents.id }).from(billEvents).where(eq(billEvents.gmailMessageId, email.id));
  if (seen) {
    await logEvent("email.duplicate_skipped", "agent", email.id, {});
    return { status: "duplicate_message", ms: ms() };
  }

  await logEvent("email.received", "agent", email.id, { source: email.source, mode, from: email.from, subject: email.subject, date: email.date });

  const allBills = await db.select().from(bills);
  const pf = prefilter(email, allBills);
  if (!pf.keep) {
    await logEvent("email.skipped", "agent", email.id, { reason: pf.reason });
    return { status: "skipped", reason: pf.reason, ms: ms() };
  }

  // Extract (model or deterministic fallback), validated by zod and checked against the source text.
  const ex = await extract(email);
  await logEvent("email.extracted", "agent", email.id, {
    ok: ex.ok,
    extractor: ex.ok ? ex.extraction.extractor : "groq",
    inputHash: ex.modelInputHash,
    output: ex.ok ? ex.extraction : undefined,
    error: ex.ok ? undefined : ex.error,
    rawOutput: ex.ok ? undefined : ex.rawOutput,
  });
  const extraction: Extraction | null = ex.ok ? ex.extraction : null;

  const engine: EngineResult | null = extraction
    ? analyze({
        extraction,
        from: email.from,
        bills: allBills,
        openCycleKeys: await openCycleKeys(db),
        text: `${email.subject}\n${emailBody(email)}`,
      })
    : null;
  if (engine) await logEvent("engine.classified", "agent", email.id, engine);
  const bill = engine?.billId ? (allBills.find((b) => b.id === engine.billId) ?? null) : null;

  const caps = bill ? await capsFor(bill, db) : null;
  const facts = {
    extraction,
    engine,
    mode,
    today: todayWAT(),
    caps: { perBillKobo: caps?.perBillKobo ?? Number.MAX_SAFE_INTEGER, monthRemainingKobo: caps?.monthRemainingKobo ?? Number.MAX_SAFE_INTEGER },
  };
  const policy = evaluatePolicy(facts);

  // The model proposes; policy can only be made stricter by it. Backfill skips the model call.
  const proposal =
    mode === "live" && extraction && engine
      ? await proposeOutcome({
          source: "email",
          extraction,
          engine: {
            classification: engine.classification,
            risk_flags: engine.riskFlags,
            previous_amount_kobo: engine.previousAmountKobo,
            open_intent_this_cycle: engine.openIntentThisCycle,
            sender_on_file: !engine.riskFlags.includes("mismatched_sender"),
            account_ref_check: engine.accountRefCheck,
          },
          bill: bill ? publicBill(bill) : null,
          caps: { per_bill_kobo: facts.caps.perBillKobo, month_remaining_kobo: facts.caps.monthRemainingKobo },
          today: facts.today,
        })
      : { proposal: null, model: null };
  if (proposal.model) {
    await logEvent("model.decide", "agent", email.id, { model: proposal.model, inputHash: proposal.inputHash, proposal: proposal.proposal, error: proposal.error });
  }
  const decision = mergeWithProposal(policy, proposal.proposal);
  await logEvent("agent.decided", "agent", email.id, {
    outcome: decision.outcome,
    riskFlags: decision.riskFlags,
    reason: decision.reason,
    policyOutcome: decision.policyOutcome,
    modelOutcome: decision.modelOutcome,
    tightenedByModel: decision.tightenedByModel,
    billId: bill?.id ?? null,
  });

  return act({ email, mode, extraction, engine, bill, decision, caps, started });
}

function publicBill(b: Bill) {
  return {
    id: b.id,
    provider: b.provider,
    plan: b.plan,
    expected_amount_kobo: b.expectedAmountKobo,
    currency: b.currency,
    next_due: b.nextDue,
    account_ref_on_file: b.accountRef ? true : false,
    covers: b.id === "dstv" ? ["dstv", "gotv"] : b.id === "data" ? ["mtn"] : [b.id],
  };
}

async function act(ctx: {
  email: InboundEmail;
  mode: ProcessMode;
  extraction: Extraction | null;
  engine: EngineResult | null;
  bill: Bill | null;
  decision: FinalDecision;
  caps: Awaited<ReturnType<typeof capsFor>> | null;
  started: number;
}): Promise<ProcessResult> {
  const { email, mode, extraction, engine, bill, decision } = ctx;
  const db = getDb();
  let outcome = decision.outcome;
  const riskFlags = [...decision.riskFlags];

  const created = await db.transaction(async (tx) => {
    const [event] = await tx
      .insert(billEvents)
      .values({
        billId: bill?.id ?? null,
        gmailMessageId: email.id,
        source: mode === "backfill" ? "backfill" : email.source,
        fromAddr: email.from,
        subject: email.subject,
        receivedAt: new Date(email.date),
        extracted: extraction,
        classification: engine?.classification ?? "ambiguous",
        outcome,
        amountKobo: extraction?.amount_kobo ?? null,
        riskFlags,
        snippet: snippet(emailBody(email)),
      })
      .onConflictDoNothing()
      .returning();
    if (!event) return { duplicate: true as const };

    if (outcome === "create_intent" && bill && extraction?.amount_kobo != null && extraction.due_date && engine?.cycleKey) {
      const made = await createIntent(
        {
          billId: bill.id,
          billEventId: event.id,
          cycleKey: engine.cycleKey,
          amountKobo: extraction.amount_kobo,
          currency: extraction.currency ?? "NGN",
          dueDate: extraction.due_date,
          riskFlags,
          reason: decision.reason,
        },
        tx,
      );
      if (!made) {
        outcome = "ignore";
        riskFlags.push("duplicate");
        await logEvent("intent.duplicate_cycle", "agent", event.id, { cycleKey: engine.cycleKey }, tx);
        return { duplicate: false as const, event, made: null };
      }
      await logEvent("intent.created", "agent", made.intent.id, {
        billId: bill.id,
        cycleKey: made.intent.cycleKey,
        amountKobo: made.intent.amountKobo,
        dueDate: made.intent.dueDate,
        riskFlags,
        expiresAt: made.intent.expiresAt.toISOString(),
        billEventId: event.id,
      }, tx);
      return { duplicate: false as const, event, made };
    }
    if (outcome === "update_bill" && bill && extraction) {
      const update = billUpdateFor(bill, extraction, decision.reason);
      if (update) {
        await tx.update(bills).set(update).where(eq(bills.id, bill.id));
        await logEvent("bill.updated", "agent", bill.id, { ...update, lastPaidAt: update.lastPaidAt?.toISOString(), reason: decision.reason, billEventId: event.id }, tx);
      }
    }
    return { duplicate: false as const, event, made: null };
  });

  if (created.duplicate) return { status: "duplicate_message", ms: Date.now() - ctx.started };
  const { event, made } = created;

  if (made && bill) {
    await sendApprovalRequest(made.intent, bill, made.nonce, {
      previousKobo: engine?.previousAmountKobo ?? null,
      source: "email",
      capKobo: ctx.caps?.perBillKobo,
    });
  } else if (outcome === "flag") {
    await logEvent("flag.raised", "agent", event.id, { riskFlags, reason: decision.reason, billId: bill?.id ?? null, from: email.from });
    if (mode === "live") {
      const who = flagSubject(bill, engine, riskFlags);
      const reason = await flagReason(riskFlags, { fromDomain: engine?.senderDomain ?? "", subject: email.subject });
      await sendFlagNotice(event.id, who, reason, `${env.appUrl}/audit?subject=${event.id}`);
    }
  }

  return {
    status: "processed",
    outcome,
    riskFlags,
    reason: decision.reason,
    billId: bill?.id ?? null,
    billEventId: event.id,
    intentId: made?.intent.id,
    extractor: extraction?.extractor,
    ms: Date.now() - ctx.started,
  };
}

function flagSubject(bill: Bill | null, engine: EngineResult | null, flags: string[]): string {
  const name = bill ? (providerNames[bill.id] ?? bill.id) : null;
  if (name && (flags.includes("mismatched_sender") || flags.includes("lookalike_domain"))) return `${name} lookalike email`;
  if (name) return `${name} email`;
  return engine?.senderDomain ? `email from ${engine.senderDomain}` : "an email";
}

type BillUpdate = Partial<Pick<Bill, "expectedAmountKobo" | "nextDue" | "lastPaidAt">>;

/** What an update_bill outcome changes. Receipts advance the due date; other notices only record the amount. */
export function billUpdateFor(bill: Bill, ex: Extraction, reason: string): BillUpdate | null {
  if (ex.amount_kobo === null || !ex.due_date) return null;
  const update: BillUpdate = { expectedAmountKobo: ex.amount_kobo };
  const next = addDays(ex.due_date, bill.cycleDays);
  if (ex.kind === "receipt") {
    update.lastPaidAt = new Date(ex.due_date + "T12:00:00+01:00");
    if (!bill.nextDue || next > bill.nextDue) update.nextDue = next;
  } else if (reason === "backfill_history") {
    if (!bill.nextDue || next > bill.nextDue) update.nextDue = next;
  }
  return update;
}

/**
 * Due scheduler (hourly). Silent providers such as data bundles get an approval request
 * 3 days before the stored next due date, from the stored expected amount.
 */
export async function runDueCheck(today = todayWAT()): Promise<{ created: string[] }> {
  const db = getDb();
  const horizon = addDays(today, 3);
  const active = await db.select().from(bills).where(eq(bills.active, true));
  const created: string[] = [];
  for (const bill of active) {
    if (!bill.nextDue || bill.expectedAmountKobo === null || bill.nextDue > horizon) continue;
    const cycleKey = cycleKeyFor(bill.id, bill.nextDue);
    const [existing] = await db
      .select({ id: paymentIntents.id })
      .from(paymentIntents)
      .where(and(eq(paymentIntents.billId, bill.id), eq(paymentIntents.cycleKey, cycleKey)))
      .limit(1);
    if (existing) continue;

    const caps = await capsFor(bill, db);
    const flags: RiskFlag[] = [];
    if (bill.expectedAmountKobo > caps.perBillKobo || bill.expectedAmountKobo > caps.monthRemainingKobo) flags.push("over_cap");
    if (bill.currency !== "NGN") {
      await logEvent("flag.raised", "agent", bill.id, { riskFlags: ["unsupported_currency"], source: "schedule" });
      continue;
    }
    const proposal = await proposeOutcome({
      source: "schedule",
      extraction: { provider: bill.id, amount_kobo: bill.expectedAmountKobo, due_date: bill.nextDue, currency: bill.currency },
      engine: { classification: "normal", risk_flags: flags, previous_amount_kobo: bill.expectedAmountKobo, open_intent_this_cycle: false },
      bill: publicBill(bill),
      caps: { per_bill_kobo: caps.perBillKobo, month_remaining_kobo: caps.monthRemainingKobo },
      today,
    });
    const decision = mergeWithProposal({ outcome: "create_intent", riskFlags: flags, reason: "scheduled_due" }, proposal.proposal);
    await logEvent("agent.decided", "agent", bill.id, {
      source: "schedule",
      outcome: decision.outcome,
      riskFlags: decision.riskFlags,
      reason: decision.reason,
      modelOutcome: decision.modelOutcome,
      cycleKey,
    });
    if (decision.outcome !== "create_intent") continue;

    const made = await db.transaction(async (tx) => {
      const [event] = await tx
        .insert(billEvents)
        .values({
          billId: bill.id,
          source: "schedule",
          classification: "normal",
          outcome: "create_intent",
          amountKobo: bill.expectedAmountKobo,
          riskFlags: decision.riskFlags,
          snippet: `Scheduled: due ${bill.nextDue}`,
          receivedAt: new Date(),
        })
        .returning();
      const m = await createIntent(
        {
          billId: bill.id,
          billEventId: event!.id,
          cycleKey,
          amountKobo: bill.expectedAmountKobo!,
          currency: "NGN",
          dueDate: bill.nextDue,
          riskFlags: decision.riskFlags,
          reason: "scheduled_due",
        },
        tx,
      );
      if (m) {
        await logEvent("intent.created", "agent", m.intent.id, {
          billId: bill.id,
          cycleKey,
          amountKobo: m.intent.amountKobo,
          dueDate: m.intent.dueDate,
          source: "schedule",
          expiresAt: m.intent.expiresAt.toISOString(),
        }, tx);
      }
      return m;
    });
    if (!made) continue;
    created.push(made.intent.id);
    await sendApprovalRequest(made.intent, bill, made.nonce, { previousKobo: bill.expectedAmountKobo, source: "schedule", capKobo: caps.perBillKobo });
  }
  return { created };
}
