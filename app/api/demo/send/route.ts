import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { requireOwner } from "@/lib/http";
import { queueFixture } from "@/web/demo";

/** Fixtures mode only: queue a fixture email through the real pipeline. */
export async function POST(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  if (env.inboxSource !== "fixtures") return NextResponse.json({ error: "Only in fixtures mode." }, { status: 409 });
  const p = z.object({ fixture: z.string().regex(/^[a-z0-9-]+$/) }).safeParse(await request.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Invalid fixture" }, { status: 400 });
  try {
    return NextResponse.json(await queueFixture(p.data.fixture));
  } catch {
    return NextResponse.json({ error: "Unknown fixture" }, { status: 404 });
  }
}
