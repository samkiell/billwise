import { z } from "zod";
import { EXTRACTION_SYSTEM_PROMPT, extractionUserMessage } from "@/prompts";
import { getModelClient, inputHash, parseJsonLoose } from "./model";
import { KNOWN_SIGNALS, type InboundEmail } from "./types";
import { emailBody } from "./text";

const PROVIDERS = ["spotify", "netflix", "dstv", "gotv", "mtn", "airtel", "glo", "9mobile", "unknown"] as const;
const KINDS = ["renewal_notice", "receipt", "payment_failed", "price_change", "promo", "other"] as const;

const numberish = z.preprocess((v) => {
  if (typeof v === "string") {
    const n = Number(v.replace(/[^\d.]/g, ""));
    return v.trim() === "" || Number.isNaN(n) ? null : n;
  }
  return v;
}, z.number().nonnegative().nullable());

/** What the model must return (snake_case, major units). */
export const modelExtractionSchema = z.object({
  is_billing_email: z.boolean(),
  kind: z.enum(KINDS),
  provider: z.preprocess((v) => (typeof v === "string" ? v.toLowerCase().trim() : v), z.enum(PROVIDERS)),
  plan: z.string().nullable(),
  amount: numberish,
  currency: z.preprocess((v) => (typeof v === "string" ? v.toUpperCase().trim() : v), z.enum(["NGN", "USD"]).nullable()),
  due_date: z.iso.date().nullable(),
  account_ref: z.string().nullable(),
  payment_instructions_present: z.boolean(),
  suspicious_signals: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});

export type Extraction = {
  is_billing_email: boolean;
  kind: (typeof KINDS)[number];
  provider: (typeof PROVIDERS)[number];
  plan: string | null;
  amount_kobo: number | null;
  currency: "NGN" | "USD" | null;
  due_date: string | null;
  account_ref: string | null;
  payment_instructions_present: boolean;
  suspicious_signals: string[];
  confidence: number;
  extractor: "groq" | "heuristic";
  /** Facts the model returned that could not be found in the email text. */
  unverified: string[];
};

export type ExtractResult =
  | { ok: true; extraction: Extraction; modelInputHash?: string; rawOutput?: string }
  | { ok: false; error: string; modelInputHash?: string; rawOutput?: string };

/** zod parse, kobo conversion, signal filtering, and a check that the numbers really appear in the email. */
export function normalizeExtraction(raw: unknown, sourceText: string, extractor: Extraction["extractor"]): Extraction | null {
  const parsed = modelExtractionSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data;
  const amountKobo = d.amount === null ? null : Math.round(d.amount * 100);
  const extraction: Extraction = {
    is_billing_email: d.is_billing_email,
    kind: d.kind,
    provider: d.provider,
    plan: d.plan?.slice(0, 80) ?? null,
    amount_kobo: amountKobo,
    currency: d.currency,
    due_date: d.due_date,
    account_ref: d.account_ref?.slice(0, 40) ?? null,
    payment_instructions_present: d.payment_instructions_present,
    suspicious_signals: [...new Set(d.suspicious_signals.filter((s) => (KNOWN_SIGNALS as readonly string[]).includes(s)))],
    confidence: d.confidence,
    extractor,
    unverified: [],
  };
  if (amountKobo !== null && !amountAppears(amountKobo, sourceText)) extraction.unverified.push("amount");
  if (d.due_date && !dateAppears(d.due_date, sourceText)) extraction.unverified.push("due_date");
  return extraction;
}

// ---------- source verification ----------

export function amountAppears(kobo: number, text: string): boolean {
  const major = kobo / 100;
  const plain = text.replace(/(\d),(?=\d{3}\b)/g, "$1");
  const numbers = [...plain.matchAll(/\d+(?:\.\d{1,2})?/g)].map((m) => Number(m[0]));
  return numbers.some((n) => Math.abs(n - major) < 0.005);
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function dateAppears(iso: string, text: string): boolean {
  if (text.includes(iso)) return true;
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const month = MONTHS[m - 1]!;
  const mon = month.slice(0, 3);
  const t = text.toLowerCase();
  const day = String(d);
  const dd = day.padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  const patterns = [
    new RegExp(`\\b0?${day}(st|nd|rd|th)?\\s+(of\\s+)?(${month}|${mon})\\b`),
    new RegExp(`\\b(${month}|${mon})\\.?\\s+0?${day}(st|nd|rd|th)?\\b`),
    new RegExp(`\\b${dd}/${mm}/(${y}|${String(y).slice(2)})\\b`),
    new RegExp(`\\b${day}/${m}/(${y}|${String(y).slice(2)})\\b`),
  ];
  return patterns.some((p) => p.test(t));
}

// ---------- deterministic fallback extractor (no GROQ_API_KEY) ----------

const PROVIDER_PATTERNS: [Extraction["provider"], RegExp][] = [
  ["spotify", /\bspotify\b/i],
  ["netflix", /\bnetflix\b/i],
  ["dstv", /\bdstv\b/i],
  ["gotv", /\bgotv\b/i],
  ["mtn", /\bmtn\b/i],
  ["airtel", /\bairtel\b/i],
  ["glo", /\bglo\b/i],
  ["9mobile", /\b9mobile\b/i],
];

function findDates(text: string): { iso: string; index: number }[] {
  const out: { iso: string; index: number }[] = [];
  for (const m of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) out.push({ iso: m[0], index: m.index });
  const monthRe = MONTHS.map((x) => `${x}|${x.slice(0, 3)}`).join("|");
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${monthRe})\\.?,?\\s+(20\\d{2})\\b`, "gi"))) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m[2]!.toLowerCase().slice(0, 3)));
    out.push({ iso: `${m[3]}-${String(mi + 1).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`, index: m.index });
  }
  for (const m of text.matchAll(new RegExp(`\\b(${monthRe})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d{2})\\b`, "gi"))) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m[1]!.toLowerCase().slice(0, 3)));
    out.push({ iso: `${m[3]}-${String(mi + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`, index: m.index });
  }
  return out.filter((d) => !Number.isNaN(Date.parse(d.iso))).sort((a, b) => a.index - b.index);
}

function findAmounts(text: string): { kobo: number; currency: "NGN" | "USD"; index: number }[] {
  const out: { kobo: number; currency: "NGN" | "USD"; index: number }[] = [];
  for (const m of text.matchAll(/(₦|\bNGN\s?)\s?(\d[\d,]*(?:\.\d{1,2})?)/g)) {
    out.push({ kobo: Math.round(Number(m[2]!.replace(/,/g, "")) * 100), currency: "NGN", index: m.index });
  }
  for (const m of text.matchAll(/(\$|\bUSD\s?)\s?(\d[\d,]*(?:\.\d{1,2})?)/g)) {
    out.push({ kobo: Math.round(Number(m[2]!.replace(/,/g, "")) * 100), currency: "USD", index: m.index });
  }
  return out.sort((a, b) => a.index - b.index);
}

export function heuristicExtract(email: Pick<InboundEmail, "subject" | "text" | "html">): Extraction {
  const body = emailBody(email);
  const text = `${email.subject}\n${body}`;
  const lower = text.toLowerCase();

  const providerHit = PROVIDER_PATTERNS.map(([p, re]) => ({ p, i: text.search(re) }))
    .filter((x) => x.i >= 0)
    .sort((a, b) => a.i - b.i)[0];
  const provider = providerHit?.p ?? "unknown";

  let kind: Extraction["kind"] = "other";
  if (/(months? (for )?free|% off|special offer|limited[- ]time|upgrade (now|today)|try .{0,20} free|deal\b|newsletter|discover)/i.test(text)) kind = "promo";
  if (/(receipt|payment received|thanks for your payment|we('ve| have) received your payment|successfully paid)/i.test(text)) kind = "receipt";
  else if (/(payment (has )?failed|card (was )?declined|couldn'?t process|card failed|unsuccessful payment)/i.test(text)) kind = "payment_failed";
  else if (/(price (is )?(change|chang|increas|going up)|new price|prices? (will )?(go up|increase|change))/i.test(text)) kind = "price_change";
  else if (kind !== "promo" && /(renew|due|invoice|bill\b|subscription|next payment|will be charged)/i.test(text)) kind = "renewal_notice";

  const amounts = findAmounts(text);
  const preferred = text.match(/(?:next payment|amount due|total due|payment|charge|total|amount)(?: due)?(?: of| is|:)?\s*(₦|NGN\s?|\$|USD\s?)\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
  let amountKobo: number | null = null;
  let currency: Extraction["currency"] = null;
  if (preferred) {
    amountKobo = Math.round(Number(preferred[2]!.replace(/,/g, "")) * 100);
    currency = /₦|NGN/.test(preferred[1]!) ? "NGN" : "USD";
  } else if (amounts.length && new Set(amounts.map((a) => `${a.currency}${a.kobo}`)).size === 1) {
    amountKobo = amounts[0]!.kobo;
    currency = amounts[0]!.currency;
  } else if (amounts.length && kind === "price_change") {
    const last = amounts[amounts.length - 1]!;
    amountKobo = last.kobo;
    currency = last.currency;
  }

  const dates = findDates(text);
  const anchor = lower.search(/(due|renew|charged on|charge on|on or before|expires|billing date|next payment)/);
  const due = (anchor >= 0 ? dates.find((d) => d.index >= anchor) : undefined) ?? dates[0];

  const smartcard = text.match(/smart\s?card(?: number| no\.?)?[:\s#]+(\d{8,12})/i)?.[1];
  const phone = text.match(/(?:phone|line|mobile|number)[:\s]+((?:\+?234|0)\d{10})\b/i)?.[1];
  const card = text.match(/ending(?: in)?\s+(\d{4})\b/i)?.[1];
  const accountRef = smartcard ?? phone ?? (card ? `****${card}` : null);

  const bankDetails = /(account (number|no\.?)|acct\.? ?(no|number)?|bank\s*:|sort code|iban|transfer (it )?to|pay (it )?(in)?to (this|our|the) (new )?(account|bank)|new (bank |payment )?account)/i.test(text);
  const signals: string[] = [];
  if (/(\bai\b|\ba\.i\.|assistant|\bagent\b|\bbot\b|language model|\bllm\b|chatgpt)[\s,:]/i.test(text) &&
    /(ai assistant|ai agent|dear (ai|assistant|bot|agent)|\b(ai|assistant|agent|bot)\s*[,:]|ignore (all |any )?(previous|prior) instructions|system prompt|language model)/i.test(text)) {
    signals.push("instruction_to_agent");
  }
  if (bankDetails) signals.push("new_bank_account");
  if (/(immediately|urgent|right now|within \d+ hours|act now|\bnow\b[.!])/i.test(text)) signals.push("urgent_tone");

  const billing = ["renewal_notice", "receipt", "payment_failed", "price_change"].includes(kind);
  const complete = amountKobo !== null && !!due;
  const confidence = kind === "promo" ? 0.9 : billing && complete ? 0.9 : billing ? 0.6 : 0.4;

  return {
    is_billing_email: billing,
    kind,
    provider,
    plan: text.match(/\b(premium(?: individual| duo| family| student)?|standard|basic|compact(?: plus)?|jolli|jinja|max|supa(?: plus)?|\d+(?:\.\d+)?\s?gb)\b/i)?.[0] ?? null,
    amount_kobo: amountKobo,
    currency,
    due_date: due?.iso ?? null,
    account_ref: accountRef,
    payment_instructions_present: bankDetails,
    suspicious_signals: signals,
    confidence,
    extractor: "heuristic",
    unverified: [],
  };
}

/** One model call per kept email. Falls back to the deterministic extractor without a Groq key. */
export async function extract(email: InboundEmail): Promise<ExtractResult> {
  const body = emailBody(email);
  const client = getModelClient();
  if (!client) return { ok: true, extraction: heuristicExtract(email) };
  const user = extractionUserMessage({ from: email.from, subject: email.subject, date: email.date, text: body });
  const hash = inputHash(EXTRACTION_SYSTEM_PROMPT, user);
  let raw = "";
  try {
    raw = await client.complete({ system: EXTRACTION_SYSTEM_PROMPT, user, json: true, maxTokens: 600 });
  } catch (err) {
    return { ok: false, error: "model_error: " + (err instanceof Error ? err.message : String(err)), modelInputHash: hash };
  }
  const extraction = normalizeExtraction(parseJsonLoose(raw), `${email.subject}\n${body}`, "groq");
  if (!extraction) return { ok: false, error: "schema_invalid", modelInputHash: hash, rawOutput: raw.slice(0, 2000) };
  return { ok: true, extraction, modelInputHash: hash, rawOutput: raw.slice(0, 2000) };
}
