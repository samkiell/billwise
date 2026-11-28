import { NextResponse, type NextRequest } from "next/server";
import { requireOwner } from "@/lib/http";
import { auditEvents } from "@/web/queries";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  return NextResponse.json(
    await auditEvents({ type: q.get("type") ?? undefined, bill: q.get("bill") ?? undefined, subject: q.get("subject") ?? undefined, limit: 500 }),
  );
}
