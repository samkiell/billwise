import { hmac, randomToken, safeEqual, sha256 } from "@/lib/crypto";
import { requireSecret } from "@/lib/env";

/**
 * Approval tokens: HMAC-SHA256 over intentId.expiresAt.nonce with APPROVAL_SECRET.
 * The database stores only a hash of the token. Telegram buttons carry the nonce
 * ("a:<intentId first 12>:<nonce 16>", under 64 bytes); the server recomputes the
 * token from the intent row and compares hashes. Single use: deciding the intent
 * replaces the hash.
 */

export const USED_TOKEN = "used";

export function newNonce(): string {
  return randomToken(12); // 16 base64url chars
}

export function signApproval(intentId: string, expiresAt: Date, nonce: string): string {
  return hmac("sha256", requireSecret("APPROVAL_SECRET"), `${intentId}.${expiresAt.toISOString()}.${nonce}`);
}

export function tokenHashFor(intentId: string, expiresAt: Date, nonce: string): string {
  return sha256(signApproval(intentId, expiresAt, nonce));
}

export function verifyApprovalNonce(
  intent: { id: string; expiresAt: Date; tokenHash: string },
  nonce: string,
  now: Date = new Date(),
): boolean {
  if (!nonce || nonce.length !== 16 || intent.tokenHash === USED_TOKEN) return false;
  if (intent.expiresAt.getTime() <= now.getTime()) return false;
  return safeEqual(tokenHashFor(intent.id, intent.expiresAt, nonce), intent.tokenHash);
}

export type CallbackAction = "a" | "r" | "c" | "d";

export function callbackData(action: CallbackAction, intentId: string, nonce?: string): string {
  const data = nonce ? `${action}:${intentId.slice(0, 12)}:${nonce}` : `${action}:${intentId.slice(0, 12)}`;
  if (Buffer.byteLength(data) > 64) throw new Error("callback_data over 64 bytes");
  return data;
}

export function parseCallback(data: string): { action: CallbackAction; idPrefix: string; nonce?: string } | null {
  const m = /^([arcd]):([0-9a-f-]{12})(?::([A-Za-z0-9_-]{16}))?$/.exec(data);
  if (!m) return null;
  return { action: m[1] as CallbackAction, idPrefix: m[2]!, nonce: m[3] };
}

/** Signed, time-limited confirm for /resume ("z:<ts36>:<mac16>"). */
export function resumeCallback(now = Date.now()): string {
  const ts = Math.floor(now / 1000).toString(36);
  return `z:${ts}:${hmac("sha256", requireSecret("APPROVAL_SECRET"), "resume:" + ts).slice(0, 16)}`;
}

export function verifyResumeCallback(data: string, now = Date.now()): boolean {
  const m = /^z:([0-9a-z]+):([0-9a-f]{16})$/.exec(data);
  if (!m) return false;
  const issued = parseInt(m[1]!, 36) * 1000;
  if (now - issued > 10 * 60_000 || issued > now + 60_000) return false;
  return safeEqual(hmac("sha256", requireSecret("APPROVAL_SECRET"), "resume:" + m[1]).slice(0, 16), m[2]!);
}
