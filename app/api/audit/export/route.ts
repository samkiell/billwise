import { type NextRequest } from "next/server";
import { asc } from "drizzle-orm";
import { getDb } from "@/db/client";
import { events } from "@/db/schema";
import { requireOwner } from "@/lib/http";

export const dynamic = "force-dynamic";

/** The trace: every audit event as JSONL, oldest first. */
export async function GET(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const rows = await getDb().select().from(events).orderBy(asc(events.id));
  const body =
    rows
      .map((r) => JSON.stringify({ id: r.id, at: r.createdAt, type: r.type, actor: r.actor, subject: r.subjectId, payload: r.payload }))
      .join("\n") + "\n";
  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "content-disposition": `attachment; filename="billwise-trace-${new Date().toISOString().slice(0, 10)}.jsonl"`,
    },
  });
}
