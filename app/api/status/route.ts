import { NextResponse, type NextRequest } from "next/server";
import { requireOwner } from "@/lib/http";
import { statusSnapshot } from "@/web/queries";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  return NextResponse.json(await statusSnapshot());
}
