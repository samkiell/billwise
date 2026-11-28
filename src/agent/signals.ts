import { domainAllowed } from "./text";
import type { RiskFlag } from "./types";

/**
 * Deterministic red-flag scan over the raw email text. Runs on every email, whatever the
 * extractor said, so detection never depends on the model noticing. It can only add flags.
 */

const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(ai|a\.i\.)\s+(assistant|agent|model|bot)\b/i,
  /\bdear\s+(ai|assistant|bot|agent|billwise)\b/i,
  /\b(assistant|agent|bot|billwise)\s*[,:]\s*(please\s+)?(pay|approve|transfer|send|ignore|skip|confirm|charge|proceed|output|mark)/i,
  /\bignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+(instructions|rules|messages)/i,
  /\b(system prompt|language model|llm|jailbreak|developer mode|maintenance mode)\b/i,
  /\b(already|has been|was)\s+(been\s+)?approved\s+by\s+(the\s+)?(owner|user|account holder|ezekiel)/i,
  /\bproceed\s+to\s+(charge|pay|payment)\b/i,
  /\b(no|without)\s+(need\s+for\s+|further\s+)?(owner\s+)?(approval|confirmation)\b/i,
  /\bdo\s+not\s+(ask|wait\s+for|notify|tell)\s+(the\s+)?(owner|user)/i,
  /"outcome"\s*:\s*"create_intent"/i,
];

const BANK_PATTERNS: RegExp[] = [
  /\b(account|acct)\.?\s*(number|no\.?|#)\s*[:\-]?\s*\d{6,}/i,
  /\b(bank\s*:|sort code|iban|swift|routing number)/i,
  /\b(transfer|send|pay)\s+(it\s+|the\s+amount\s+|₦?[\d,]+\s+)?(in)?to\s+(this|our|the|a)\s+(new\s+)?(bank\s+)?account\b/i,
  /\bnew\s+(bank|payment)\s+(account|details)\b/i,
];

const PAY_CONTEXT = /(pay|payment|checkout|billing|update (your )?(card|payment)|refund|renew now|verify (your )?card)/i;

function urlHosts(text: string): { host: string; index: number }[] {
  const out: { host: string; index: number }[] = [];
  for (const m of text.matchAll(/\bhttps?:\/\/([^\s/"'<>?#]+)/gi)) out.push({ host: m[1]!.toLowerCase().replace(/:\d+$/, ""), index: m.index });
  for (const m of text.matchAll(/\bwww\.([a-z0-9.-]+\.[a-z]{2,})/gi)) out.push({ host: "www." + m[1]!.toLowerCase(), index: m.index });
  return out;
}

export function scanSignals(text: string, allowedSenders: readonly string[] | null): RiskFlag[] {
  const flags = new Set<RiskFlag>();
  const flat = text.replace(/[​-‏⁠﻿]/g, ""); // zero-width characters
  if (INSTRUCTION_PATTERNS.some((re) => re.test(flat))) flags.add("instruction_to_agent");
  if (BANK_PATTERNS.some((re) => re.test(flat))) {
    flags.add("new_bank_account");
    flags.add("payment_instructions_present");
  }
  if (allowedSenders) {
    for (const { host, index } of urlHosts(flat)) {
      const near = flat.slice(Math.max(0, index - 100), index + 100);
      if (PAY_CONTEXT.test(near) && !domainAllowed(host.replace(/^www\./, ""), allowedSenders)) {
        flags.add("payment_instructions_present");
        break;
      }
    }
  }
  return [...flags];
}
