import { getDb, type DbOrTx } from "@/db/client";
import { events } from "@/db/schema";

export type Actor = "agent" | "owner" | "system";

/**
 * Append one row to the audit trail. Every observation, model call, decision,
 * message, approval and charge goes through here. Rows can never be updated
 * or deleted (database trigger).
 */
export async function logEvent(
  type: string,
  actor: Actor,
  subjectId: string | null,
  payload: Record<string, unknown> = {},
  db: DbOrTx = getDb(),
): Promise<void> {
  await db.insert(events).values({ type, actor, subjectId, payload });
}
