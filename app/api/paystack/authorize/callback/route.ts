import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { logEvent } from "@/lib/audit";
import { requireOwner } from "@/lib/http";
import { updateSettings } from "@/lib/settings";
import { HttpPaystack } from "@/payments/paystack";

/** Verifies the ₦100 setup charge and saves the reusable authorization code and last 4 digits. */
export async function GET(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const reference = request.nextUrl.searchParams.get("reference") ?? "";
  const back = (q: string) => NextResponse.redirect(new URL(`/settings/payment?card=${q}`, request.url));
  if (!reference.startsWith("bw_auth_") || !env.paystackSecret) return back("error");
  const data = await new HttpPaystack(env.paystackSecret).verifyAuthorization(reference);
  const auth = data?.authorization;
  if (data?.status !== "success" || !auth?.reusable) {
    await logEvent("paystack.card_failed", "system", null, { reference, status: data?.status });
    return back("failed");
  }
  await updateSettings({ paystackAuthCode: auth.authorization_code, paystackCardLast4: auth.last4 });
  await logEvent("paystack.card_saved", "owner", null, { last4: auth.last4, reference });
  return back("saved");
}
