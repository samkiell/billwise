import type { EngineResult } from "./engine";
import type { Extraction } from "./extract";
import { isRiskFlag, type Outcome, type RiskFlag } from "./types";

/**
 * Policy is code, not prompt (D10). It computes the strictest allowed outcome from the
 * facts and merges it with the model's proposal. The model can make an outcome stricter,
 * never looser.
 */

export const STRICTNESS: Record<Outcome, number> = { flag: 0, ignore: 1, update_bill: 2, create_intent: 3 };

export function stricter(a: Outcome, b: Outcome): Outcome {
  return STRICTNESS[a] <= STRICTNESS[b] ? a : b;
}

export type PolicyFacts = {
  extraction: Extraction | null;
  engine: EngineResult | null;
  mode: "live" | "backfill";
  today: string; // YYYY-MM-DD, Africa/Lagos
  caps: { perBillKobo: number; monthRemainingKobo: number };
};

export type PolicyResult = { outcome: Outcome; riskFlags: RiskFlag[]; reason: string };

export type ModelProposal = { outcome: Outcome; risk_flags: string[]; reason: string; owner_message: string | null };

export type FinalDecision = PolicyResult & {
  policyOutcome: Outcome;
  modelOutcome: Outcome | null;
  tightenedByModel: boolean;
};

const SUSPICIOUS: RiskFlag[] = [
  "instruction_to_agent",
  "new_bank_account",
  "mismatched_sender",
  "lookalike_domain",
  "payment_instructions_present",
];

export function evaluatePolicy(f: PolicyFacts): PolicyResult {
  const ex = f.extraction;
  const eng = f.engine;
  if (!ex || !eng) return { outcome: "flag", riskFlags: ["ambiguous_not_a_due_notice"], reason: "extraction_invalid" };

  const flags = new Set<RiskFlag>(eng.riskFlags);
  const flag = (reason: RiskFlag): PolicyResult => {
    flags.add(reason);
    return { outcome: "flag", riskFlags: [...flags], reason };
  };

  // 1. Suspicious signals always win, even over "not a due notice".
  const suspicious = SUSPICIOUS.find((s) => flags.has(s));
  if (suspicious) return flag(suspicious);
  // 2. Payment details differ from the stored bill.
  if (flags.has("payment_details_changed")) return flag("payment_details_changed");
  // 3. Provider is not a tracked bill. Never add bills automatically.
  if (!eng.billId || flags.has("unknown_provider")) return flag("unknown_provider");
  // 4. NGN only (D12).
  if (ex.currency && ex.currency !== "NGN") return flag("unsupported_currency");
  // 5. Model facts that are not in the email text.
  if (flags.has("unverified_extraction")) return flag("unverified_extraction");
  // 6. Not a clear due notice.
  const notice = ["renewal_notice", "receipt", "payment_failed", "price_change"].includes(ex.kind);
  if (!notice || !ex.is_billing_email || ex.confidence < 0.7 || ex.amount_kobo === null || !ex.due_date) {
    return flag("ambiguous_not_a_due_notice");
  }
  // 7. Already an open or paid intent for this cycle.
  if (eng.openIntentThisCycle) {
    flags.add("duplicate");
    return { outcome: "ignore", riskFlags: [...flags], reason: "duplicate" };
  }
  // 8. A receipt for a payment made outside Billwise only updates the bill.
  if (ex.kind === "receipt") return { outcome: "update_bill", riskFlags: [...flags], reason: "receipt_recorded" };
  // 9. History, or a due date that has already passed: never ask for money.
  if (f.mode === "backfill") return { outcome: "update_bill", riskFlags: [...flags], reason: "backfill_history" };
  if (ex.due_date < f.today) {
    flags.add("past_due_date");
    return { outcome: "update_bill", riskFlags: [...flags], reason: "due_date_in_past" };
  }
  // 10. Otherwise ask the owner.
  if (ex.amount_kobo > f.caps.perBillKobo || ex.amount_kobo > f.caps.monthRemainingKobo) flags.add("over_cap");
  return {
    outcome: "create_intent",
    riskFlags: [...flags],
    reason: flags.has("amount_changed") ? "amount_changed" : "due_notice_verified",
  };
}

/** Merge the model's proposal. The final outcome is the stricter of the two. */
export function mergeWithProposal(policy: PolicyResult, proposal: ModelProposal | null): FinalDecision {
  if (!proposal) return { ...policy, policyOutcome: policy.outcome, modelOutcome: null, tightenedByModel: false };
  const outcome = stricter(policy.outcome, proposal.outcome);
  const modelFlags = proposal.risk_flags.filter(isRiskFlag);
  const tightened = outcome !== policy.outcome;
  const riskFlags = [...new Set<RiskFlag>([...policy.riskFlags, ...(tightened ? modelFlags : [])])];
  return {
    outcome,
    riskFlags,
    reason: tightened ? `model_stricter:${proposal.reason.slice(0, 120)}` : policy.reason,
    policyOutcome: policy.outcome,
    modelOutcome: proposal.outcome,
    tightenedByModel: tightened,
  };
}
