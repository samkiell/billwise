import type { AuditEvent } from "@/db/schema";
import { naira, providerNames } from "@/lib/format";
import { flagWords, type Tone } from "./ui";

type P = Record<string, unknown>;

/** One plain line per audit event: what Billwise saw, decided, or did. */
export function describeEvent(e: Pick<AuditEvent, "type" | "payload" | "subjectId">): { text: string; tone: Tone } {
  const p = (e.payload ?? {}) as P;
  const bill = (id: unknown) => providerNames[String(id)] ?? String(id ?? "");
  const flags = (v: unknown) => (Array.isArray(v) ? v.map((f) => flagWords(String(f))).join(", ") : "");
  switch (e.type) {
    case "email.received":
      return { text: `Email received from ${String(p.from)}: “${String(p.subject).slice(0, 70)}”`, tone: "neutral" };
    case "email.skipped":
      return { text: `Skipped, not billing (${String(p.reason).replaceAll("_", " ")})`, tone: "neutral" };
    case "email.extracted":
      return p.ok
        ? { text: `Extracted by ${String(p.extractor)}: ${p.output && (p.output as P).amount_kobo ? naira(Number((p.output as P).amount_kobo)) : "no amount"}, due ${String((p.output as P)?.due_date ?? "none")}`, tone: "neutral" }
        : { text: `Extraction failed (${String(p.error)}), treated as ambiguous`, tone: "flagged" };
    case "engine.classified":
      return { text: `Matched ${p.billId ? bill(p.billId) : "no tracked bill"}: ${String(p.classification)}${(p.riskFlags as string[])?.length ? `, ${flags(p.riskFlags)}` : ""}`, tone: p.classification === "suspicious" ? "flagged" : "neutral" };
    case "model.decide":
      return { text: `Model proposed ${String((p.proposal as P)?.outcome ?? "nothing")}`, tone: "neutral" };
    case "agent.decided":
      return {
        text: `Decided: ${String(p.outcome).replace("_", " ")}${(p.riskFlags as string[])?.length ? ` (${flags(p.riskFlags)})` : ""}${p.tightenedByModel ? ", model made it stricter" : ""}`,
        tone: p.outcome === "flag" ? "flagged" : p.outcome === "create_intent" ? "live" : "neutral",
      };
    case "intent.created":
      return { text: `Approval requested: ${bill(p.billId)} ${naira(Number(p.amountKobo))} due ${String(p.dueDate)}`, tone: "live" };
    case "intent.approved":
      return { text: `Approved via ${String(p.via)}`, tone: "live" };
    case "intent.rejected":
      return { text: `Rejected via ${String(p.via)}`, tone: "neutral" };
    case "intent.expired":
      return { text: `Approval expired, nothing paid`, tone: "neutral" };
    case "telegram.sent":
      return { text: `Telegram ${String(p.kind)}: ${String(p.text ?? "").slice(0, 90)}`, tone: "neutral" };
    case "flag.raised":
      return { text: `Flagged: ${flags(p.riskFlags)}. Nothing paid`, tone: "flagged" };
    case "payment.charging":
      return { text: `Charging ${naira(Number(p.amountKobo))}, attempt ${String(p.attempt)} (${String(p.mode)}), ref ${String(p.reference)}`, tone: "live" };
    case "payment.paid":
      return { text: `Paid ${naira(Number(p.amountKobo))} via ${String(p.source)}, ref ${String(p.reference)}`, tone: "paid" };
    case "payment.webhook_confirmed":
      return { text: `Paystack webhook confirmed ${String(p.reference)}`, tone: "paid" };
    case "payment.declined":
      return { text: `Declined on attempt ${String(p.attempt)}: ${String(p.message)}. Retry scheduled`, tone: "flagged" };
    case "payment.failed":
      return { text: `Failed after ${String(p.attempt)} attempts. Stopped`, tone: "failed" };
    case "payment.refused":
      return { text: `Executor refused: ${String(p.reason).replaceAll("_", " ")}`, tone: "failed" };
    case "run.skipped_paused":
      return { text: `Paused: ${String(p.readyJobs)} queued job(s) skipped`, tone: "flagged" };
    case "agent.paused":
      return { text: `Kill switch on (${String(p.via)})`, tone: "flagged" };
    case "agent.resumed":
      return { text: `Resumed (${String(p.via)})`, tone: "live" };
    case "bill.updated":
      return { text: `Bill updated: next due ${String(p.nextDue ?? "unchanged")}, expected ${p.expectedAmountKobo ? naira(Number(p.expectedAmountKobo)) : "unchanged"}`, tone: "neutral" };
    case "telegram.unknown_chat":
      return { text: `Ignored Telegram chat ${String(p.chatId)}`, tone: "neutral" };
    default:
      return { text: e.type.replaceAll(".", " ").replaceAll("_", " "), tone: e.type.includes("error") || e.type.includes("dead") ? "failed" : "neutral" };
  }
}
