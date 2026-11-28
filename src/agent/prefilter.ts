import type { Bill } from "@/db/schema";
import { domainAllowed, senderDomain } from "./text";

// Word stems, not whole words: "renews", "renewed", "payments", "billing" must all match (Trap Pack tp-13).
const SUBJECT_KEYWORDS = /\b(renew\w*|receipt\w*|payment\w*|due|subscri\w*|invoice\w*|pric\w*|bill\w*|charg\w*|card|expir\w*)\b/i;
/** Mentions of a tracked provider. Lookalike scams must reach the extractor so they can be flagged. */
const PROVIDER_WORDS = /\b(spotify|netflix|dstv|gotv|multichoice|mtn)\b/i;

export type PrefilterResult = { keep: boolean; reason: string };

/** Cheap and deterministic. Decides whether an email is worth a model call. */
export function prefilter(email: { from: string; subject: string }, bills: Pick<Bill, "senders">[]): PrefilterResult {
  const domain = senderDomain(email.from);
  if (domain && bills.some((b) => domainAllowed(domain, b.senders))) return { keep: true, reason: "known_sender" };
  if (SUBJECT_KEYWORDS.test(email.subject)) return { keep: true, reason: "subject_keyword" };
  if (PROVIDER_WORDS.test(email.subject) || PROVIDER_WORDS.test(email.from)) return { keep: true, reason: "provider_mention" };
  return { keep: false, reason: "not_billing" };
}
