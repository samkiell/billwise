import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { logEvent } from "@/lib/audit";
import { handlePaystackEvent, verifyPaystackSignature } from "@/payments/webhook";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const raw = await request.text();
  const signed = verifyPaystackSignature(raw, request.headers.get("x-paystack-signature"), env.paystackSecret);
  if (!env.paystackSecret.startsWith("sk_test_") || !signed) {
    await logEvent("paystack.webhook_rejected", "system", null, { reason: "bad_signature" });
    return new NextResponse(null, { status: 401 });
  }
  const result = await handlePaystackEvent(JSON.parse(raw));
  return NextResponse.json({ ok: true, result });
}
