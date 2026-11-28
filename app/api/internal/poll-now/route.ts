import { NextResponse, type NextRequest } from "next/server";
import { logEvent } from "@/lib/audit";
import { requireOwner } from "@/lib/http";
import { enqueue } from "@/jobs/queue";

/** Force a Gmail check and a due-date check now. */
export async function POST(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const bucket = Math.floor(Date.now() / 10_000);
  await enqueue("gmail.sync", { trigger: "poll-now" }, { dedupeKey: `sync:now:${bucket}` });
  await enqueue("schedule.due_check", {}, { dedupeKey: `due:now:${bucket}` });
  await logEvent("poll.requested", "owner", null, {});
  return NextResponse.json({ ok: true });
}
