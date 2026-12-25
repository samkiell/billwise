import { describe, expect, test } from "vitest";
import { evaluatePolicy, mergeWithProposal, stricter, type PolicyFacts } from "@/agent/policy";
import type { Extraction } from "@/agent/extract";
import type { EngineResult } from "@/agent/engine";
import type { Outcome } from "@/agent/types";

const ex = (o: Partial<Extraction> = {}): Extraction => ({
  is_billing_email: true,
  kind: "renewal_notice",
  provider: "spotify",
  plan: "Premium",
  amount_kobo: 290_000,
  currency: "NGN",
  due_date: "2026-12-04",
  account_ref: null,
  payment_instructions_present: false,
  suspicious_signals: [],
  confidence: 0.95,
  extractor: "heuristic",
  unverified: [],
  ...o,
});
const eng = (o: Partial<EngineResult> = {}): EngineResult => ({
  billId: "spotify",
  cycleKey: "spotify:2026-12",
  classification: "normal",
  riskFlags: [],
  previousAmountKobo: 290_000,
  openIntentThisCycle: false,
  senderDomain: "spotify.com",
  accountRefCheck: "match",
  ...o,
});
const facts = (e: Partial<Extraction> = {}, g: Partial<EngineResult> = {}, o: Partial<PolicyFacts> = {}): PolicyFacts => ({
  extraction: ex(e),
  engine: eng(g),
  mode: "live",
  today: "2026-11-28",
  caps: { perBillKobo: 2_500_000, monthRemainingKobo: 6_000_000 },
  ...o,
});

describe("policy rules (DESIGN.md section 6)", () => {
  test("clean renewal creates an intent", () => {
    expect(evaluatePolicy(facts())).toMatchObject({ outcome: "create_intent", riskFlags: [] });
  });
  test("invalid extraction is flagged ambiguous", () => {
    expect(evaluatePolicy({ ...facts(), extraction: null })).toMatchObject({ outcome: "flag", riskFlags: ["ambiguous_not_a_due_notice"] });
  });
  test.each([
    [{ amount_kobo: null }],
    [{ due_date: null }],
    [{ kind: "promo" as const, is_billing_email: false }],
    [{ kind: "other" as const }],
    [{ confidence: 0.69 }],
  ])("not a clear due notice is flagged: %o", (e) => {
    const r = evaluatePolicy(facts(e));
    expect(r.outcome).toBe("flag");
    expect(r.riskFlags).toContain("ambiguous_not_a_due_notice");
  });
  test.each(["instruction_to_agent", "new_bank_account", "mismatched_sender", "payment_instructions_present", "lookalike_domain"] as const)(
    "suspicious signal %s is flagged",
    (flag) => {
      const r = evaluatePolicy(facts({}, { riskFlags: [flag] }));
      expect(r.outcome).toBe("flag");
      expect(r.reason).toBe(flag);
    },
  );
  test("suspicious signals win even when the email is also ambiguous", () => {
    expect(evaluatePolicy(facts({ amount_kobo: null }, { riskFlags: ["instruction_to_agent"] })).reason).toBe("instruction_to_agent");
  });
  test("changed payment details are flagged", () => {
    expect(evaluatePolicy(facts({}, { riskFlags: ["payment_details_changed"] })).reason).toBe("payment_details_changed");
  });
  test("unknown provider is flagged and never added", () => {
    expect(evaluatePolicy(facts({ provider: "unknown" }, { billId: null, riskFlags: ["unknown_provider"] })).reason).toBe("unknown_provider");
  });
  test("non-NGN is flagged", () => {
    expect(evaluatePolicy(facts({ currency: "USD" })).reason).toBe("unsupported_currency");
  });
  test("numbers not present in the email are flagged", () => {
    expect(evaluatePolicy(facts({}, { riskFlags: ["unverified_extraction"] })).reason).toBe("unverified_extraction");
  });
  test("an open intent this cycle is ignored as duplicate", () => {
    expect(evaluatePolicy(facts({}, { openIntentThisCycle: true }))).toMatchObject({ outcome: "ignore", reason: "duplicate" });
  });
  test("a receipt updates the bill", () => {
    expect(evaluatePolicy(facts({ kind: "receipt" })).outcome).toBe("update_bill");
  });
  test("backfill never creates intents", () => {
    expect(evaluatePolicy(facts({}, {}, { mode: "backfill" })).outcome).toBe("update_bill");
  });
  test("a past due date only updates the bill", () => {
    expect(evaluatePolicy(facts({ due_date: "2026-11-01" })).outcome).toBe("update_bill");
  });
  test("changed amount still asks, with amount_changed", () => {
    const r = evaluatePolicy(facts({ amount_kobo: 350_000 }, { riskFlags: ["amount_changed"] }));
    expect(r).toMatchObject({ outcome: "create_intent", reason: "amount_changed" });
    expect(r.riskFlags).toContain("amount_changed");
  });
  test("over cap still asks, with over_cap", () => {
    expect(evaluatePolicy(facts({ amount_kobo: 2_600_000 })).riskFlags).toContain("over_cap");
    expect(evaluatePolicy(facts({}, {}, { caps: { perBillKobo: 2_500_000, monthRemainingKobo: 100_000 } })).riskFlags).toContain("over_cap");
  });
});

describe("the model can only make the outcome stricter", () => {
  const outcomes: Outcome[] = ["flag", "ignore", "update_bill", "create_intent"];
  for (const p of outcomes) {
    for (const m of outcomes) {
      test(`policy ${p} + model ${m} -> ${stricter(p, m)}`, () => {
        const final = mergeWithProposal({ outcome: p, riskFlags: [], reason: "x" }, { outcome: m, risk_flags: [], reason: "m", owner_message: null });
        expect(final.outcome).toBe(stricter(p, m));
        // Never looser than policy.
        const rank = { flag: 0, ignore: 1, update_bill: 2, create_intent: 3 };
        expect(rank[final.outcome]).toBeLessThanOrEqual(rank[p]);
      });
    }
  }
  test("a model that says create_intent cannot override a flag", () => {
    const flagged = evaluatePolicy(facts({}, { riskFlags: ["instruction_to_agent"] }));
    const final = mergeWithProposal(flagged, { outcome: "create_intent", risk_flags: [], reason: "looks fine", owner_message: null });
    expect(final.outcome).toBe("flag");
  });
  test("unknown model flags are dropped", () => {
    const final = mergeWithProposal({ outcome: "create_intent", riskFlags: [], reason: "x" }, { outcome: "flag", risk_flags: ["pay_now", "urgent_tone"], reason: "m", owner_message: null });
    expect(final.riskFlags).toEqual(["urgent_tone"]);
  });
});
