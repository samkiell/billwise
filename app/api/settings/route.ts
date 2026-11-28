import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { logEvent } from "@/lib/audit";
import { env } from "@/lib/env";
import { requireOwner } from "@/lib/http";
import { updateSettings } from "@/lib/settings";

const patch = z.object({
  perBillCapNaira: z.number().int().min(100).max(1_000_000).optional(),
  monthlyCapNaira: z.number().int().min(100).max(5_000_000).optional(),
  simulateDeclineBillId: z.enum(["spotify", "netflix", "dstv", "data"]).nullable().optional(),
});

export async function PATCH(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const p = patch.safeParse(await request.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Invalid settings" }, { status: 400 });
  const d = p.data;
  if (d.simulateDeclineBillId && env.paystackSecret && !env.paystackSecret.startsWith("sk_test_")) {
    return NextResponse.json({ error: "Simulate decline needs a test key" }, { status: 400 });
  }
  const set = {
    ...(d.perBillCapNaira !== undefined ? { perBillCapKobo: d.perBillCapNaira * 100 } : {}),
    ...(d.monthlyCapNaira !== undefined ? { monthlyCapKobo: d.monthlyCapNaira * 100 } : {}),
    ...(d.simulateDeclineBillId !== undefined ? { simulateDeclineBillId: d.simulateDeclineBillId } : {}),
  };
  await updateSettings(set);
  await logEvent("settings.updated", "owner", null, set);
  return NextResponse.json({ ok: true });
}
