import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { paymentIntents, type Bill, type PaymentIntent } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { getNotifier } from "./notifier";
import { approvalKeyboard, approvalText, changeNote, templates } from "./messages";

/** Send the approval request with signed buttons and remember the message id for later edits. */
export async function sendApprovalRequest(
  intent: PaymentIntent,
  bill: Bill,
  nonce: string,
  opts: { previousKobo: number | null; source: "email" | "schedule"; capKobo?: number },
): Promise<void> {
  const text = approvalText(intent, bill, changeNote(intent, opts.previousKobo, opts.source), opts.capKobo);
  const notifier = getNotifier();
  try {
    const messageId = await notifier.send(text, approvalKeyboard(intent.id, nonce));
    if (messageId) await getDb().update(paymentIntents).set({ telegramMessageId: messageId }).where(eq(paymentIntents.id, intent.id));
    await logEvent("telegram.sent", "agent", intent.id, { kind: "approval", text, channel: notifier.kind, messageId });
  } catch (err) {
    await logEvent("telegram.error", "system", intent.id, { kind: "approval", error: String(err).slice(0, 300) });
  }
}

export async function sendFlagNotice(subjectId: string, who: string, reason: string, link: string): Promise<void> {
  const text = templates.flag(who, reason, link);
  const notifier = getNotifier();
  try {
    const messageId = await notifier.send(text);
    await logEvent("telegram.sent", "agent", subjectId, { kind: "flag", text, channel: notifier.kind, messageId });
  } catch (err) {
    await logEvent("telegram.error", "system", subjectId, { kind: "flag", error: String(err).slice(0, 300) });
  }
}

export async function sendInfo(subjectId: string | null, text: string, kind: string): Promise<void> {
  const notifier = getNotifier();
  try {
    const messageId = await notifier.send(text);
    await logEvent("telegram.sent", "agent", subjectId, { kind, text, channel: notifier.kind, messageId });
  } catch (err) {
    await logEvent("telegram.error", "system", subjectId, { kind, error: String(err).slice(0, 300) });
  }
}
