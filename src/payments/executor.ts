import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bills, paymentIntents, type Bill, type PaymentIntent } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { env } from "@/lib/env";
import { addDays, todayWAT } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { enqueue } from "@/jobs/queue";
import { monthSpentKobo } from "@/approvals/intents";
import { getNotifier } from "@/telegram/notifier";
import { billLabel, reviewLink, templates } from "@/telegram/messages";
import { getPaystack, type ChargeResult } from "./paystack";

export const MAX_ATTEMPTS = 3;
export const RETRY_DELAY_MS = 60_000;
export const WEBHOOK_GRACE_MS = 10 * 60_000;
export const UNKNOWN_CHECK_DELAY_MS = 60_000;
export const MAX_UNKNOWN_CHECKS = 10;

export const referenceFor = (intentId: string, attempt: number) => `bw_${intentId}_${attempt}`;

export type ExecuteOutcome =
  | "paid"
  | "retry_scheduled"
  | "failed"
  | "unknown_pending_verify"
  | "skipped_paused"
  | "refused";

async function notifyEdit(intent: Pick<PaymentIntent, "id" | "telegramMessageId">, text: string) {
  const notifier = getNotifier();
  try {
    if (intent.telegramMessageId) await notifier.edit(intent.telegramMessageId, text);
    else await notifier.send(text);
  } catch (err) {
    await logEvent("telegram.error", "system", intent.id, { op: "edit", error: String(err).slice(0, 300) });
  }
}

/**
 * The payment executor. Runs only from a payment.execute job, which only approveIntent
 * (or a retry of an approved intent) enqueues. Every guard is re-checked here in code.
 */
export async function executePayment(intentId: string, attempt: number): Promise<ExecuteOutcome> {
  const db = getDb();
  const paystack = getPaystack(); // throws unless the key is sk_test_ (or simulated in fixtures mode)

  type Prep =
    | { go: false; outcome: ExecuteOutcome; reason?: string; intent?: PaymentIntent; bill?: Bill }
    | { go: true; intent: PaymentIntent; bill: Bill; reference: string; simulateDecline: boolean; authCode: string };

  const prep: Prep = await db.transaction(async (tx) => {
    // Serialise executors so the monthly cap check cannot race.
    await tx.execute(sql`select pg_advisory_xact_lock(7243901)`);
    const [row] = await tx
      .select({ intent: paymentIntents, bill: bills })
      .from(paymentIntents)
      .innerJoin(bills, eq(bills.id, paymentIntents.billId))
      .where(eq(paymentIntents.id, intentId))
      .for("update", { of: paymentIntents });
    if (!row) return { go: false, outcome: "refused", reason: "not_found" };
    const { intent, bill } = row;
    const s = await getSettings(tx);
    const refuse = async (reason: string, fail = false): Promise<Prep> => {
      await logEvent("payment.refused", "system", intent.id, { reason, attempt }, tx);
      if (fail) {
        await tx
          .update(paymentIntents)
          .set({ status: "failed", lastError: reason })
          .where(eq(paymentIntents.id, intent.id));
        await logEvent("flag.raised", "system", intent.id, { riskFlags: [reason], billId: intent.billId }, tx);
      }
      return { go: false, outcome: fail ? "failed" : "refused", reason, intent, bill };
    };

    if (s.agentPaused) {
      await logEvent("payment.skipped_paused", "system", intent.id, { attempt }, tx);
      return { go: false, outcome: "skipped_paused" };
    }
    if (intent.status !== "approved" && intent.status !== "retry_wait") return refuse(`not_approved:${intent.status}`);
    if (intent.attempts >= attempt) return refuse("stale_attempt");
    if (intent.currency !== "NGN") return refuse("unsupported_currency", true);
    const perBill = bill.capKobo ?? s.perBillCapKobo;
    const spent = await monthSpentKobo(tx, intent.id);
    const overCap = intent.amountKobo > perBill || spent + intent.amountKobo > s.monthlyCapKobo;
    if (overCap && !intent.riskFlags.includes("over_cap")) return refuse("cap_exceeded_not_confirmed", true);
    if (paystack.mode === "test" && !s.paystackAuthCode) return refuse("no_card_authorization", true);

    const reference = referenceFor(intent.id, attempt);
    const [charging] = await tx
      .update(paymentIntents)
      .set({ status: "charging", attempts: attempt, paystackRef: reference })
      .where(and(eq(paymentIntents.id, intent.id), inArray(paymentIntents.status, ["approved", "retry_wait"])))
      .returning();
    await logEvent("payment.charging", "system", intent.id, {
      attempt,
      reference,
      amountKobo: intent.amountKobo,
      mode: paystack.mode,
      overCapConfirmed: overCap || undefined,
    }, tx);
    return {
      go: true,
      intent: charging!,
      bill,
      reference,
      simulateDecline: s.simulateDeclineBillId === bill.id,
      authCode: s.paystackAuthCode ?? "SIMULATED",
    };
  });

  if (!prep.go) {
    if (prep.outcome === "failed" && prep.intent && prep.bill) {
      await notifyEdit(prep.intent, `Payment for ${billLabel(prep.bill)} was stopped: ${prep.reason?.replaceAll("_", " ")}. Nothing was paid. Review: ${reviewLink("/approvals")}`);
    }
    return prep.outcome;
  }

  const { intent, bill, reference } = prep;
  let result: ChargeResult;
  if (prep.simulateDecline) {
    result = { kind: "declined", message: "simulated decline (dev switch)" };
  } else {
    result = await paystack.chargeAuthorization({
      authorizationCode: prep.authCode,
      email: env.ownerEmail,
      amountKobo: intent.amountKobo,
      reference,
    });
  }
  await logEvent("payment.charge_result", "system", intent.id, { attempt, reference, result });

  if (result.kind === "success") {
    if (result.amountKobo !== intent.amountKobo || result.currency !== "NGN") {
      await logEvent("flag.raised", "system", intent.id, { riskFlags: ["amount_mismatch"], result });
      return "unknown_pending_verify";
    }
    await settlePaid(reference, "charge");
    await enqueue("payment.verify", { intentId: intent.id, reference, check: 0 }, {
      dedupeKey: `verify:${reference}:webhook`,
      runAt: new Date(Date.now() + WEBHOOK_GRACE_MS),
    });
    return "paid";
  }
  if (result.kind === "declined") return handleDecline(intent.id, attempt, result.message, bill);
  return resolveUnknown(intent.id, reference, attempt, 0);
}

/** Decline path (D8): retry twice, one minute apart, then failed and flagged. */
export async function handleDecline(intentId: string, attempt: number, message: string, bill?: Bill): Promise<ExecuteOutcome> {
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    if (attempt < MAX_ATTEMPTS) {
      const [row] = await tx
        .update(paymentIntents)
        .set({ status: "retry_wait", lastError: message })
        .where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.status, "charging"), eq(paymentIntents.attempts, attempt)))
        .returning();
      if (!row) return null;
      const runAt = new Date(Date.now() + RETRY_DELAY_MS);
      await enqueue("payment.execute", { intentId, attempt: attempt + 1 }, { dedupeKey: `pay:${intentId}:${attempt + 1}`, runAt }, tx);
      await logEvent("payment.declined", "system", intentId, { attempt, message, retryAt: runAt.toISOString() }, tx);
      return { row, outcome: "retry_scheduled" as const };
    }
    const [row] = await tx
      .update(paymentIntents)
      .set({ status: "failed", lastError: message })
      .where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.status, "charging")))
      .returning();
    if (!row) return null;
    await logEvent("payment.failed", "system", intentId, { attempt, message }, tx);
    await logEvent("flag.raised", "system", intentId, { riskFlags: ["payment_failed_3x"], billId: row.billId }, tx);
    return { row, outcome: "failed" as const };
  });
  if (!outcome) return "refused";
  const b = bill ?? (await db.select().from(bills).where(eq(bills.id, outcome.row.billId)))[0]!;
  await notifyEdit(
    outcome.row,
    outcome.outcome === "retry_scheduled" ? templates.retrying(billLabel(b), attempt) : templates.failed(billLabel(b)),
  );
  return outcome.outcome;
}

/**
 * Unknown outcome (network error, 5xx, pending). Never resend: verify the reference first and
 * retry only if Paystack says the charge did not succeed.
 */
export async function resolveUnknown(intentId: string, reference: string, attempt: number, check: number): Promise<ExecuteOutcome> {
  const v = await getPaystack().verify(reference);
  await logEvent("payment.verify", "system", intentId, { reference, check, result: v });
  if (v.kind === "success") {
    await settlePaid(reference, "verify");
    return "paid";
  }
  if (v.kind === "failed" || v.kind === "not_found") {
    return handleDecline(intentId, attempt, v.kind === "failed" ? v.message : "verify: reference not found, charge did not happen");
  }
  if (check + 1 >= MAX_UNKNOWN_CHECKS) {
    await logEvent("flag.raised", "system", intentId, { riskFlags: ["payment_outcome_unknown"], reference });
    const [row] = await getDb().select().from(paymentIntents).where(eq(paymentIntents.id, intentId));
    if (row) await notifyEdit(row, `Paystack has not confirmed payment ${reference}. Billwise will not retry it. Check dashboard.`);
    return "unknown_pending_verify";
  }
  await enqueue("payment.verify", { intentId, reference, check: check + 1, attempt }, {
    dedupeKey: `verify:${reference}:${check + 1}`,
    runAt: new Date(Date.now() + UNKNOWN_CHECK_DELAY_MS),
  });
  return "unknown_pending_verify";
}

/**
 * Settle a successful charge. Idempotent: whichever of charge result, webhook or verify
 * arrives first moves the intent to paid and advances the bill; later ones only confirm.
 */
export async function settlePaid(reference: string, source: "charge" | "webhook" | "verify", amountKobo?: number): Promise<boolean> {
  const db = getDb();
  const res = await db.transaction(async (tx) => {
    const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.paystackRef, reference)).for("update");
    if (!intent) {
      await logEvent("payment.unknown_reference", "system", null, { reference, source }, tx);
      return null;
    }
    if (amountKobo !== undefined && amountKobo !== intent.amountKobo) {
      await logEvent("flag.raised", "system", intent.id, { riskFlags: ["amount_mismatch"], reference, amountKobo, source }, tx);
      return null;
    }
    const confirm = source === "webhook" ? { webhookConfirmedAt: new Date() } : {};
    if (intent.status === "paid") {
      if (source === "webhook" && !intent.webhookConfirmedAt) {
        await tx.update(paymentIntents).set(confirm).where(eq(paymentIntents.id, intent.id));
        await logEvent("payment.webhook_confirmed", "system", intent.id, { reference }, tx);
      }
      return null;
    }
    if (!["charging", "retry_wait"].includes(intent.status)) {
      await logEvent("payment.settle_ignored", "system", intent.id, { reference, status: intent.status, source }, tx);
      return null;
    }
    const [paid] = await tx
      .update(paymentIntents)
      .set({ status: "paid", paidAt: new Date(), lastError: null, ...confirm })
      .where(eq(paymentIntents.id, intent.id))
      .returning();
    const [bill] = await tx.select().from(bills).where(eq(bills.id, intent.billId)).for("update");
    const base = intent.dueDate ?? bill!.nextDue ?? todayWAT();
    const nextDue = addDays(base, bill!.cycleDays);
    await tx
      .update(bills)
      .set({ nextDue, expectedAmountKobo: intent.amountKobo, lastPaidAt: new Date() })
      .where(eq(bills.id, intent.billId));
    await logEvent("payment.paid", "system", intent.id, { reference, source, amountKobo: intent.amountKobo }, tx);
    if (source === "webhook") await logEvent("payment.webhook_confirmed", "system", intent.id, { reference }, tx);
    await logEvent("bill.updated", "system", intent.billId, { nextDue, expectedAmountKobo: intent.amountKobo, reason: "paid" }, tx);
    return { paid: paid!, bill: bill! };
  });
  if (!res) return false;
  await notifyEdit(res.paid, templates.paid(billLabel(res.bill), res.paid.amountKobo, reference));
  return true;
}

/** payment.verify job: runs 10 minutes after a charge with no webhook, or while an outcome is unknown. */
export async function verifyJob(payload: { intentId: string; reference: string; check?: number; attempt?: number }) {
  const db = getDb();
  const [intent] = await db.select().from(paymentIntents).where(eq(paymentIntents.id, payload.intentId));
  if (!intent) return "missing";
  if (intent.status === "paid") {
    if (intent.webhookConfirmedAt) return "already_confirmed";
    const v = await getPaystack().verify(payload.reference);
    await logEvent("payment.verify", "system", intent.id, { reference: payload.reference, result: v, reason: "no_webhook" });
    if (v.kind === "success") await logEvent("payment.verified_no_webhook", "system", intent.id, { reference: payload.reference });
    else if (v.kind === "failed") await logEvent("flag.raised", "system", intent.id, { riskFlags: ["paid_but_verify_failed"], result: v });
    return v.kind;
  }
  if (intent.status === "charging") {
    return resolveUnknown(intent.id, payload.reference, payload.attempt ?? intent.attempts, payload.check ?? 0);
  }
  return `no_action:${intent.status}`;
}
