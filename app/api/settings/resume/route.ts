import { NextResponse, type NextRequest } from "next/server";
import { requireOwner } from "@/lib/http";
import { setPaused } from "@/lib/settings";

export async function POST(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  await setPaused(false, "web");
  return NextResponse.json({ paused: false });
}
