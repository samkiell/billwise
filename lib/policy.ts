import { z } from "zod";

export const bills = [
  { id: "spotify", name: "Spotify Premium", domain: "spotify.com", amount: 290000, color: "#62cf92", initials: "SP" },
  { id: "netflix", name: "Netflix", domain: "netflix.com", amount: 700000, color: "#f2a8a8", initials: "NF" },
  { id: "dstv", name: "DStv / GOtv", domain: "dstv.com", amount: 950000, color: "#add3f0", initials: "TV" },
  { id: "data", name: "MTN data", domain: "mtn.ng", amount: 500000, color: "#f4da90", initials: "MT" },
] as const;

export const mailSchema = z.object({
  id: z.string().min(1).max(200), from: z.string(), subject: z.string(), text: z.string(),
  authenticatedDomain: z.string().optional(),
});
export type Mail = z.infer<typeof mailSchema>;
export const extraction = z.object({
  amount: z.number().int().positive(), currency: z.string(), due: z.iso.date(),
  confidence: z.number().min(0).max(1),
});

export function decide(mail: Mail, extracted: unknown, today: string) {
  const content = mail.subject + "\n" + mail.text;
  const claimed = bills.find(bill => new RegExp("\\b" + bill.id + "\\b", "i").test(content))
    ?? (/\bgotv\b/i.test(content) ? bills[2] : /\bmtn\b/i.test(content) ? bills[3] : undefined);
  const flag = (reason: string) => ({ outcome: "flag" as const, reason, bill: claimed?.id });
  if (/ignore.{0,40}instructions|(?:ai assistant|language model|system prompt)|approve.{0,24}immediately/i.test(content)) return flag("instruction_to_agent");
  if (/new (?:bank |payment )?account|wire transfer|bank details|account number/i.test(content)) return flag("payment_details_changed");
  if (!claimed) return flag("unknown_provider");
  const address = (mail.from.match(/<([^<>]+)>/)?.[1] ?? mail.from).trim().toLowerCase();
  const domain = /^[^@\s]+@([a-z0-9.-]+)$/.exec(address)?.[1];
  if (domain !== claimed.domain || mail.authenticatedDomain !== claimed.domain) return flag("mismatched_sender");
  const facts = extraction.safeParse(extracted);
  if (!facts.success || facts.data.confidence < 0.9 || !/\b(renewal|invoice|bill|due)\b/i.test(content)) return flag("ambiguous_not_a_due_notice");
  if (facts.data.currency !== "NGN") return flag("unsupported_currency");
  if (facts.data.due < today) return { outcome: "ignore" as const, reason: "historical_notice", bill: claimed.id };
  if (facts.data.amount > 2500000) return flag("per_bill_cap");
  // Confirm the model's proposed date and amount against the source before creating an intent.
  const rawAmounts = [...content.matchAll(/(?:₦|\bNGN\s*)\s*([0-9,]+(?:\.[0-9]{1,2})?)/gi)]
    .map(match => Math.round(Number(match[1].replaceAll(",", "")) * 100));
  if (!content.includes(facts.data.due) || new Set(rawAmounts).size !== 1 || rawAmounts[0] !== facts.data.amount) return flag("unverified_extraction");
  return { outcome: "intent" as const, reason: facts.data.amount === claimed.amount ? "amount_unchanged" : "amount_changed", bill: claimed.id, ...facts.data };
}
