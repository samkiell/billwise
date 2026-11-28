import type { Bill, PaymentIntent } from "@/db/schema";
import { callbackData } from "@/approvals/tokens";
import { env } from "@/lib/env";
import { naira, providerNames, shortDate } from "@/lib/format";
import type { Keyboard } from "./notifier";

/** Fixed templates (PROMPTS.md section 3). Code fills them; the model only ever supplies a flag reason. */

export function billLabel(bill: Pick<Bill, "id" | "plan">): string {
  const name = providerNames[bill.id] ?? bill.id;
  return bill.plan ? `${name} ${bill.plan}` : name;
}

export function changeNote(intent: Pick<PaymentIntent, "amountKobo" | "riskFlags">, previousKobo: number | null, source: "email" | "schedule"): string {
  if (intent.riskFlags.includes("amount_changed") && previousKobo !== null) {
    const dir = intent.amountKobo > previousKobo ? "Up" : "Down";
    return `${dir} from ${naira(previousKobo)} last time`;
  }
  if (previousKobo === null) return "First payment Billwise has tracked";
  return source === "schedule" ? "Scheduled renewal, same as last time" : "Same as last month";
}

export function approvalText(
  intent: Pick<PaymentIntent, "amountKobo" | "dueDate" | "riskFlags">,
  bill: Pick<Bill, "id" | "plan">,
  note: string,
  capKobo?: number,
): string {
  let text = `${billLabel(bill)}: ${naira(intent.amountKobo)} due ${shortDate(intent.dueDate)}. ${note}.`;
  if (intent.riskFlags.includes("over_cap") && capKobo) text += ` Over your ${naira(capKobo)} cap.`;
  return text + " Approve?";
}

export function approvalKeyboard(intentId: string, nonce: string): Keyboard {
  return [
    [
      { text: "Approve", data: callbackData("a", intentId, nonce) },
      { text: "Reject", data: callbackData("r", intentId, nonce) },
      { text: "Details", data: callbackData("d", intentId) },
    ],
  ];
}

export function overCapKeyboard(intentId: string, nonce: string): Keyboard {
  return [
    [{ text: "Yes, pay over cap", data: callbackData("c", intentId, nonce) }],
    [{ text: "Reject", data: callbackData("r", intentId, nonce) }],
  ];
}

export function reviewLink(path = "/audit"): string {
  return `${env.appUrl}${path}`;
}

export const templates = {
  flag: (who: string, reason: string, link: string) => `Flagged: ${who}. ${reason}. Nothing was paid. Review: ${link}`,
  approvedTelegram: () => "Approved. Paying now.",
  approvedWeb: () => "Approved on web. Paying now.",
  rejectedWeb: () => "Rejected on web. Nothing was paid.",
  rejected: () => "Rejected. Nothing was paid.",
  paid: (bill: string, amount: number, ref: string) => `Paid: ${bill} ${naira(amount)}. Ref ${ref}.`,
  retrying: (bill: string, attempt: number) => `Payment for ${bill} was declined. Retrying in 1 minute (attempt ${attempt + 1} of 3).`,
  failed: (bill: string) => `Payment failed 3 times for ${bill}. Stopped retrying. Check dashboard.`,
  expired: () => "This approval expired. Nothing was paid.",
  paused: () => "Billwise paused. Nothing will run.",
  resumeAsk: () => "Turn Billwise back on?",
  resumed: () => "Billwise is running again.",
  pausedApprove: () => "Billwise is paused. Resume it before approving.",
  freeText: () => "Text never approves a payment. Use the Approve button on a request.",
};
