import { NextResponse, type NextRequest } from "next/server";
import { requireOwner } from "@/lib/http";
import { sendInfo } from "@/telegram/notify";
import { getNotifier } from "@/telegram/notifier";

export async function POST(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  if (getNotifier().kind !== "telegram") return NextResponse.json({ error: "Telegram is not configured." }, { status: 400 });
  await sendInfo(null, "Billwise test message. This chat receives approvals and flags.", "test");
  return NextResponse.json({ ok: true });
}
