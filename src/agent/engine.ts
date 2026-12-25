import type { Bill } from "@/db/schema";
import type { Extraction } from "./extract";
import { domainAllowed, senderDomain } from "./text";
import { scanSignals } from "./signals";
import type { RiskFlag } from "./types";

export type Classification = "normal" | "changed" | "suspicious" | "ambiguous" | "duplicate" | "unknown";

export type EngineResult = {
  billId: string | null;
  cycleKey: string | null;
  classification: Classification;
  riskFlags: RiskFlag[];
  previousAmountKobo: number | null;
  openIntentThisCycle: boolean;
  senderDomain: string;
  /** Result of comparing the email's account ref with the stored one. The model sees this, never the number. */
  accountRefCheck: "match" | "differs" | "not_in_email" | "none_on_file";
};

const PROVIDER_TO_BILL: Record<string, string> = {
  spotify: "spotify",
  netflix: "netflix",
  dstv: "dstv",
  gotv: "dstv",
  mtn: "data",
  airtel: "data",
  glo: "data",
  "9mobile": "data",
};

const PROVIDER_WORD: Record<string, RegExp> = {
  spotify: /spotify/i,
  netflix: /netflix/i,
  dstv: /dstv|gotv|multichoice/i,
  data: /mtn|airtel|glo|9mobile/i,
};

export function cycleKeyFor(billId: string, dueDate: string): string {
  return `${billId}:${dueDate.slice(0, 7)}`;
}

function normRef(ref: string): string {
  const digits = ref.replace(/\D/g, "");
  if (/^\*+\d{4}$/.test(ref.replace(/\s/g, "")) || /ending/i.test(ref)) return "card:" + digits.slice(-4);
  if (digits.startsWith("234") && digits.length === 13) return "0" + digits.slice(3);
  return digits || ref.toLowerCase();
}

/** Compare a reference from an email with the stored one. Masked cards compare on the last 4 digits. */
export function refsDiffer(stored: string | null, seen: string | null): boolean {
  if (!stored || !seen) return false;
  const a = normRef(stored);
  const b = normRef(seen);
  if (a.startsWith("card:") || b.startsWith("card:")) return a.slice(-4) !== b.slice(-4);
  return a !== b;
}

/**
 * Bill engine. Matches the email to a tracked bill and compares it with that bill's
 * record and history. Never trusts the model's provider without the sender check.
 */
export function analyze(input: {
  extraction: Extraction;
  from: string;
  bills: Bill[];
  openCycleKeys: ReadonlySet<string>;
  /** Raw subject + body. Scanned in code for red flags, whatever the extractor said. */
  text?: string;
}): EngineResult {
  const { extraction: ex, bills } = input;
  const domain = senderDomain(input.from);
  const flags = new Set<RiskFlag>();
  for (const s of ex.suspicious_signals) flags.add(s as RiskFlag); // urgent_tone is informational only
  if (ex.payment_instructions_present) flags.add("payment_instructions_present");
  if (ex.unverified.length) flags.add("unverified_extraction");

  // Match: model provider first, then the sender domain.
  let bill = bills.find((b) => b.id === PROVIDER_TO_BILL[ex.provider] && b.active);
  const bySender = bills.find((b) => b.active && domain && domainAllowed(domain, b.senders));
  if (!bill && bySender) bill = bySender;

  if (bill) {
    if (!domain || !domainAllowed(domain, bill.senders)) {
      flags.add("mismatched_sender");
      if (PROVIDER_WORD[bill.id]?.test(domain)) flags.add("lookalike_domain");
    }
    if (refsDiffer(bill.accountRef, ex.account_ref)) flags.add("payment_details_changed");
  } else {
    flags.add("unknown_provider");
  }
  if (ex.currency && ex.currency !== "NGN") flags.add("unsupported_currency");
  if (input.text) for (const f of scanSignals(input.text, bill?.senders ?? null)) flags.add(f);

  const cycleKey = bill && ex.due_date ? cycleKeyFor(bill.id, ex.due_date) : null;
  const open = cycleKey ? input.openCycleKeys.has(cycleKey) : false;
  if (open) flags.add("duplicate");
  const previous = bill?.expectedAmountKobo ?? null;
  if (bill && previous !== null && ex.amount_kobo !== null && ex.amount_kobo !== previous) flags.add("amount_changed");

  const suspicious = ["instruction_to_agent", "new_bank_account", "mismatched_sender", "lookalike_domain", "payment_instructions_present", "payment_details_changed"] as const;
  let classification: Classification = "normal";
  if (suspicious.some((f) => flags.has(f))) classification = "suspicious";
  else if (!bill) classification = "unknown";
  else if (ex.confidence < 0.7 || ex.amount_kobo === null || !ex.due_date || !ex.is_billing_email || flags.has("unverified_extraction")) classification = "ambiguous";
  else if (open) classification = "duplicate";
  else if (flags.has("amount_changed") || flags.has("unsupported_currency")) classification = "changed";

  return {
    billId: bill?.id ?? null,
    cycleKey,
    classification,
    riskFlags: [...flags],
    previousAmountKobo: previous,
    openIntentThisCycle: open,
    senderDomain: domain,
    accountRefCheck: !bill?.accountRef ? "none_on_file" : !ex.account_ref ? "not_in_email" : refsDiffer(bill.accountRef, ex.account_ref) ? "differs" : "match",
  };
}
