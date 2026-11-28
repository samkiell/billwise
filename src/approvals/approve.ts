import { and, eq, gt, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { paymentIntents, type PaymentIntent } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { isPaused } from "@/lib/settings";
import { enqueue } from "@/jobs/queue";
import { getNotifier } from "@/telegram/notifier";
import { templates } from "@/telegram/messages";
import { USED_TOKEN, verifyApprovalNonce } from "./tokens";

export type Via = "telegram" | "web";

export type DecisionResult =
  | { ok: true; intent: PaymentIntent }
  | {
      ok: false;
      reason: "not_found" | "invalid_token" | "paused" | "needs_over_cap_confirm" | "expired" | "already_decided";
      intent?: PaymentIntent;
    };

/**
 * The one approval function, used by Telegram and the web. A conditional update decides:
 * only a pending, unexpired intent can move, so the first action wins and the loser sees who won.
 * Only an approval enqueues payment.execute, and the executor re-checks everything.
 */
export async function approveIntent(args: {
  intentId: string;
  via: Via;
  nonce?: string;
  confirmOverCap?: boolean;
}): Promise<DecisionResult> {
  return decide({ ...args, approve: true });
}

export async function rejectIntent(args: { intentId: string; via: Via; nonce?: string }): Promise<DecisionResult> {
  return decide({ ...args, approve: false });
}

async function decide(args: {
  intentId: string;
  via: Via;
  nonce?: string;
  confirmOverCap?: boolean;
  approve: boolean;
}): Promise<DecisionResult> {
  const db = getDb();
  const [intent] = await db.select().from(paymentIntents).where(eq(paymentIntents.id, args.intentId));
  if (!intent) return { ok: false, reason: "not_found" };

  // Telegram taps must carry a valid signed token. Web calls are covered by the owner session.
  if (args.via === "telegram" && intent.status === "pending" && !verifyApprovalNonce(intent, args.nonce ?? "")) {
    await logEvent("approval.invalid_token", "owner", intent.id, { via: args.via });
    return { ok: false, reason: "invalid_token", intent };
  }
  if (args.approve && (await isPaused(db))) {
    await logEvent("approval.blocked_paused", "owner", intent.id, { via: args.via });
    return { ok: false, reason: "paused", intent };
  }
  if (args.approve && intent.status === "pending" && intent.riskFlags.includes("over_cap") && !args.confirmOverCap) {
    return { ok: false, reason: "needs_over_cap_confirm", intent };
  }

  const result = await db.transaction(async (tx) => {
    const [won] = await tx
      .update(paymentIntents)
      .set({
        status: args.approve ? "approved" : "rejected",
        approvedVia: args.via,
        decidedAt: new Date(),
        tokenHash: USED_TOKEN,
      })
      .where(and(eq(paymentIntents.id, intent.id), eq(paymentIntents.status, "pending"), gt(paymentIntents.expiresAt, sql`now()`)))
      .returning();
    if (!won) return null;
    await logEvent(args.approve ? "intent.approved" : "intent.rejected", "owner", won.id, {
      via: args.via,
      amountKobo: won.amountKobo,
      billId: won.billId,
      overCapConfirmed: args.approve && won.riskFlags.includes("over_cap") ? true : undefined,
    }, tx);
    if (args.approve) {
      await enqueue("payment.execute", { intentId: won.id, attempt: 1 }, { dedupeKey: `pay:${won.id}:1` }, tx);
    }
    return won;
  });

  if (!result) {
    const [current] = await db.select().from(paymentIntents).where(eq(paymentIntents.id, intent.id));
    const expired = current?.status === "expired" || (current?.status === "pending" && current.expiresAt.getTime() <= Date.now());
    await logEvent("approval.lost_race", "owner", intent.id, { via: args.via, currentStatus: current?.status, decidedVia: current?.approvedVia });
    return { ok: false, reason: expired ? "expired" : "already_decided", intent: current };
  }

  // Keep the Telegram message in step with the decision, whichever channel made it.
  if (result.telegramMessageId) {
    const text = args.approve
      ? args.via === "web"
        ? templates.approvedWeb()
        : templates.approvedTelegram()
      : args.via === "web"
        ? templates.rejectedWeb()
        : templates.rejected();
    try {
      await getNotifier().edit(result.telegramMessageId, text);
    } catch (err) {
      await logEvent("telegram.error", "system", result.id, { op: "edit", error: String(err).slice(0, 300) });
    }
  }
  return { ok: true, intent: result };
}
