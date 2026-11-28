import { NextResponse, type NextRequest } from "next/server";
import { approveIntent } from "@/approvals/approve";
import { requireOwner } from "@/lib/http";

const messages: Record<string, [string, number]> = {
  not_found: ["Not found.", 404],
  paused: ["Billwise is paused. Resume it before approving.", 409],
  needs_over_cap_confirm: ["This is over your cap. Confirm to pay over cap.", 409],
  expired: ["This approval expired. Nothing was paid.", 409],
  already_decided: ["Already handled.", 409],
  invalid_token: ["Invalid token.", 403],
};

/** Web approve uses the same approveIntent as Telegram. First action wins. */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => ({}))) as { confirmOverCap?: boolean };
  const r = await approveIntent({ intentId: id, via: "web", confirmOverCap: body.confirmOverCap === true });
  if (r.ok) return NextResponse.json({ ok: true, status: r.intent.status });
  const [error, status] = messages[r.reason] ?? ["Not possible.", 409];
  return NextResponse.json({ error, reason: r.reason, current: r.intent?.status, via: r.intent?.approvedVia }, { status });
}
