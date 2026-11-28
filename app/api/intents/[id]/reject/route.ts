import { NextResponse, type NextRequest } from "next/server";
import { rejectIntent } from "@/approvals/approve";
import { requireOwner } from "@/lib/http";

export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const r = await rejectIntent({ intentId: id, via: "web" });
  if (r.ok) return NextResponse.json({ ok: true, status: r.intent.status });
  return NextResponse.json({ error: r.reason === "already_decided" ? "Already handled." : r.reason, reason: r.reason }, { status: 409 });
}
