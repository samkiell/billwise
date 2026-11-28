/**
 * Owner session: a signed cookie "<expiresAtMs>.<hmac>" with SESSION_SECRET.
 * Uses Web Crypto so it works in proxy.ts as well as in route handlers.
 */
export const SESSION_COOKIE = "bw_session";
export const SESSION_TTL_MS = 7 * 24 * 3600_000;

const enc = new TextEncoder();

async function key(): Promise<CryptoKey> {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be 32+ characters");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function b64url(buf: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function createSession(now = Date.now()): Promise<string> {
  const exp = String(now + SESSION_TTL_MS);
  const sig = await crypto.subtle.sign("HMAC", await key(), enc.encode("owner." + exp));
  return `${exp}.${b64url(sig)}`;
}

export async function verifySession(value: string | undefined, now = Date.now()): Promise<boolean> {
  if (!value) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < now) return false;
  try {
    return await crypto.subtle.verify("HMAC", await key(), fromB64url(sig), enc.encode("owner." + exp));
  } catch {
    return false;
  }
}

/** Constant-time string comparison without node:crypto. */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
