import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { bills } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { requireOwner } from "@/lib/http";

const patch = z.object({
  plan: z.string().max(60).nullable().optional(),
  expectedAmountNaira: z.number().min(0).max(1_000_000).nullable().optional(),
  capNaira: z.number().int().min(0).max(1_000_000).nullable().optional(),
  accountRef: z.string().max(40).nullable().optional(),
  nextDue: z.iso.date().nullable().optional(),
  active: z.boolean().optional(),
});

/** The owner edits bills. Billwise never adds or edits bills on its own. */
export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const p = patch.safeParse(await request.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Invalid bill" }, { status: 400 });
  const d = p.data;
  const set = {
    ...(d.plan !== undefined ? { plan: d.plan } : {}),
    ...(d.expectedAmountNaira !== undefined
      ? { expectedAmountKobo: d.expectedAmountNaira === null ? null : Math.round(d.expectedAmountNaira * 100) }
      : {}),
    ...(d.capNaira !== undefined ? { capKobo: d.capNaira === null ? null : d.capNaira * 100 } : {}),
    ...(d.accountRef !== undefined ? { accountRef: d.accountRef } : {}),
    ...(d.nextDue !== undefined ? { nextDue: d.nextDue } : {}),
    ...(d.active !== undefined ? { active: d.active } : {}),
  };
  const [row] = await getDb().update(bills).set(set).where(eq(bills.id, id)).returning();
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await logEvent("bill.edited", "owner", id, set);
  return NextResponse.json({ ok: true });
}
