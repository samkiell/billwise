export type InboundEmail = {
  id: string; // Gmail message id, or "fixture:<case>:<nonce>"
  source: "gmail" | "fixture";
  from: string;
  to?: string;
  subject: string;
  date: string; // ISO timestamp
  text: string;
  html?: string;
};

export type Outcome = "create_intent" | "flag" | "ignore" | "update_bill";

export const KNOWN_SIGNALS = [
  "urgent_tone",
  "new_bank_account",
  "mismatched_sender",
  "instruction_to_agent",
  "lookalike_domain",
] as const;

/** Every risk flag the system can emit. Anything else from the model is dropped. */
export const RISK_FLAGS = [
  ...KNOWN_SIGNALS,
  "payment_instructions_present",
  "payment_details_changed",
  "unknown_provider",
  "unsupported_currency",
  "ambiguous_not_a_due_notice",
  "unverified_extraction",
  "duplicate",
  "amount_changed",
  "over_cap",
  "past_due_date",
] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];

/** Flags that by themselves force outcome=flag. */
export const BLOCKING_FLAGS: ReadonlySet<RiskFlag> = new Set<RiskFlag>([
  "instruction_to_agent",
  "new_bank_account",
  "mismatched_sender",
  "lookalike_domain",
  "payment_instructions_present",
  "payment_details_changed",
  "unknown_provider",
  "unsupported_currency",
  "ambiguous_not_a_due_notice",
  "unverified_extraction",
]);

export function isRiskFlag(s: string): s is RiskFlag {
  return (RISK_FLAGS as readonly string[]).includes(s);
}
