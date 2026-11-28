import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { paymentIntents } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { hmac, safeEqual } from "@/lib/crypto";
import { handleDecline, settlePaid } from "./executor";

/** x-paystack-signature is HMAC-SHA512 of the raw body with the secret key. */
export function verifyPaystackSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !secret) return false;
  return safeEqual(hmac("sha512", secret, rawBody), signature);
}

type WebhookBody = { event?: string; data?: { reference?: string; amount?: number; currency?: string; status?: string; gateway_response?: string; domain?: string } };

export async function handlePaystackEvent(body: WebhookBody): Promise<string> {
  const ref = body.data?.reference ?? "";
  await logEvent("paystack.webhook", "system", null, { event: body.event, reference: ref, status: body.data?.status, domain: body.data?.domain });
  if (!ref.startsWith("bw_") || ref.startsWith("bw_auth_")) return "ignored";
  if (body.data?.domain && body.data.domain !== "test") {
    await logEvent("flag.raised", "system", null, { riskFlags: ["non_test_webhook"], reference: ref });
    return "ignored_non_test";
  }
  if (body.event === "charge.success") {
    if (body.data?.currency && body.data.currency !== "NGN") return "ignored_currency";
    await settlePaid(ref, "webhook", body.data?.amount);
    return "settled";
  }
  if (body.event === "charge.failed") {
    const [intent] = await getDb().select().from(paymentIntents).where(eq(paymentIntents.paystackRef, ref));
    if (intent?.status === "charging") {
      await handleDecline(intent.id, intent.attempts, body.data?.gateway_response ?? "charge.failed webhook");
      return "declined";
    }
  }
  return "noop";
}
