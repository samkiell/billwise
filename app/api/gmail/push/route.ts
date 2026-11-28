import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { logEvent } from "@/lib/audit";
import { enqueue } from "@/jobs/queue";
import { markPush } from "@/monitor/heartbeat";

export const dynamic = "force-dynamic";

const pubsub = z.object({ message: z.object({ data: z.string(), messageId: z.string().optional() }) });

/** Pub/Sub push receiver. Token checked, one gmail.sync job per historyId, 204 fast. */
export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (!env.gmailPushToken || !safeEqual(token, env.gmailPushToken)) return new NextResponse(null, { status: 403 });
  const parsed = pubsub.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new NextResponse(null, { status: 204 });
  let historyId = "unknown";
  try {
    const data = JSON.parse(Buffer.from(parsed.data.message.data, "base64").toString("utf8")) as { historyId?: string | number };
    historyId = String(data.historyId ?? "unknown");
  } catch {
    /* ack anyway; the poll covers it */
  }
  await markPush();
  const job = await enqueue("gmail.sync", { trigger: "push", historyId }, { dedupeKey: `sync:push:${historyId}` });
  if (job) await logEvent("gmail.push_received", "system", null, { historyId });
  return new NextResponse(null, { status: 204 });
}
