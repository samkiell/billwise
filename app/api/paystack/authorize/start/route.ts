import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { requireOwner } from "@/lib/http";
import { HttpPaystack } from "@/payments/paystack";

/** One-time ₦100 test card authorization. Returns Paystack's checkout URL. */
export async function POST(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  if (!env.paystackSecret) return NextResponse.json({ error: "Set PAYSTACK_SECRET_KEY (sk_test_) first." }, { status: 400 });
  try {
    const url = await new HttpPaystack(env.paystackSecret).initialize({
      email: env.ownerEmail,
      amountKobo: 10_000,
      reference: `bw_auth_${Date.now()}`,
      callbackUrl: `${env.appUrl}/api/paystack/authorize/callback`,
    });
    return NextResponse.json({ url });
  } catch (err) {
    return NextResponse.json({ error: String(err instanceof Error ? err.message : err) }, { status: 502 });
  }
}
