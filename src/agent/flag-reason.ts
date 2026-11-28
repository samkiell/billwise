import { FLAG_REASON_PROMPT } from "@/prompts";
import { getModelClient } from "./model";

const FALLBACK: Record<string, string> = {
  instruction_to_agent: "It gave orders to the agent",
  new_bank_account: "It asked to pay a new account",
  payment_instructions_present: "It included its own payment instructions",
  mismatched_sender: "It claims to be a tracked provider but came from another domain",
  lookalike_domain: "It came from a lookalike domain",
  payment_details_changed: "Its payment details differ from the ones on file",
  unknown_provider: "It is from a provider Billwise does not track",
  unsupported_currency: "It is not in naira, and Billwise only pays in naira",
  ambiguous_not_a_due_notice: "It looks like a promo or notice, with no clear amount or due date",
  unverified_extraction: "The amount or date could not be confirmed in the email text",
  payment_failed_3x: "The payment was declined three times",
  payment_outcome_unknown: "Paystack did not confirm whether the payment went through",
  cap_exceeded_not_confirmed: "The amount is over your cap and was not confirmed",
};

/** Deterministic sentence for a set of flag codes. A flag is never blocked by the model. */
export function fallbackFlagReason(flags: readonly string[]): string {
  const ordered = [
    "new_bank_account",
    "instruction_to_agent",
    "mismatched_sender",
    "lookalike_domain",
    "payment_details_changed",
    "payment_instructions_present",
    "unknown_provider",
    "unsupported_currency",
    "unverified_extraction",
    "ambiguous_not_a_due_notice",
    "payment_failed_3x",
    "payment_outcome_unknown",
    "cap_exceeded_not_confirmed",
  ];
  const picked = ordered.filter((f) => flags.includes(f)).slice(0, 2);
  if (!picked.length) return "Something about it did not look right";
  const parts = picked.map((f) => FALLBACK[f]!);
  if (parts.length === 2) return `${parts[0]} and ${parts[1]!.replace(/^It /, "").replace(/^Its /, "its ").replace(/^The /, "the ")}`;
  return parts[0]!;
}

/** Strip anything that could carry a link, account number or instruction from the email. */
export function sanitizeReason(s: string): string {
  return s
    .replace(/https?:\/\/\S+|www\.\S+/gi, "[link]")
    .replace(/\b\d{6,}\b/g, "[number]")
    .replace(/[\r\n]+/g, " ")
    .replace(/["“”]/g, "")
    .trim()
    .slice(0, 140);
}

export async function flagReason(flags: readonly string[], ctx: { fromDomain: string; subject: string }): Promise<string> {
  const fallback = fallbackFlagReason(flags);
  const client = getModelClient();
  if (!client) return fallback;
  try {
    const user = `Codes: ${JSON.stringify(flags)}  Sender: ${ctx.fromDomain}  Subject: ${ctx.subject.slice(0, 120).replace(/\d{6,}/g, "")}`;
    const out = await client.complete({ system: FLAG_REASON_PROMPT, user, json: false, maxTokens: 80 });
    const clean = sanitizeReason(out).replace(/\.$/, "");
    return clean.length >= 10 ? clean : fallback;
  } catch {
    return fallback;
  }
}
