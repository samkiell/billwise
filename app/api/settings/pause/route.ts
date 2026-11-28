import { NextResponse, type NextRequest } from "next/server";
import { requireOwner } from "@/lib/http";
import { setPaused } from "@/lib/settings";

/** Kill switch. The worker checks it before every job and every charge. */
export async function POST(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  await setPaused(true, "web");
  return NextResponse.json({ paused: true });
}
