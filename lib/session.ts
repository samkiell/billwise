import { createHmac, timingSafeEqual } from "node:crypto";

export function sessionToken() {
  const secret = process.env.BILLWISE_SECRET;
  if (!secret || secret.length < 32 || !process.env.OWNER_PASSWORD) return undefined;
  return createHmac("sha256", secret).update("billwise-owner:" + process.env.OWNER_PASSWORD).digest("hex");
}

export function equal(provided: string, expected: string) {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
