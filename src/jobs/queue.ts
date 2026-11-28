import { and, eq, inArray, lte, sql, count, lt } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/db/client";
import { jobs, type Job } from "@/db/schema";

export type JobKind =
  | "gmail.sync"
  | "gmail.backfill"
  | "gmail.renew_watch"
  | "email.process"
  | "schedule.due_check"
  | "intent.expire"
  | "payment.execute"
  | "payment.verify"
  | "digest.weekly";

/** Insert a job. A repeated dedupeKey is a no-op, which makes every trigger idempotent. */
export async function enqueue(
  kind: JobKind,
  payload: Record<string, unknown>,
  opts: { dedupeKey?: string; runAt?: Date } = {},
  db: DbOrTx = getDb(),
): Promise<Job | null> {
  const [row] = await db
    .insert(jobs)
    .values({ kind, payload, dedupeKey: opts.dedupeKey ?? null, runAt: opts.runAt ?? new Date() })
    .onConflictDoNothing({ target: jobs.dedupeKey })
    .returning();
  return row ?? null;
}

/** Claim the next ready job. FOR UPDATE SKIP LOCKED means two workers never take the same job. */
export async function claimNext(db: DbOrTx = getDb()): Promise<Job | null> {
  const next = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.status, "queued"), lte(jobs.runAt, sql`now()`)))
    .orderBy(jobs.runAt, jobs.id)
    .limit(1)
    .for("update", { skipLocked: true });
  const [job] = await db
    .update(jobs)
    .set({ status: "running", tries: sql`${jobs.tries} + 1`, lockedAt: sql`now()` })
    .where(inArray(jobs.id, next))
    .returning();
  return job ?? null;
}

export async function completeJob(id: number, db: DbOrTx = getDb()) {
  await db.update(jobs).set({ status: "done", lockedAt: null }).where(eq(jobs.id, id));
}

/** Put a job back in the queue without counting the try (used when paused mid-claim). */
export async function releaseJob(id: number, db: DbOrTx = getDb()) {
  await db
    .update(jobs)
    .set({ status: "queued", tries: sql`greatest(${jobs.tries} - 1, 0)`, lockedAt: null })
    .where(eq(jobs.id, id));
}

/** Non-payment job failures back off at 30s, 2m, 10m, then the job is dead. */
export const RETRY_BACKOFF_MS = [30_000, 120_000, 600_000];

export async function failJob(job: Job, error: string, db: DbOrTx = getDb()): Promise<"retry" | "dead"> {
  const delay = RETRY_BACKOFF_MS[job.tries - 1];
  if (delay === undefined) {
    await db.update(jobs).set({ status: "dead", lastError: error, lockedAt: null }).where(eq(jobs.id, job.id));
    return "dead";
  }
  await db
    .update(jobs)
    .set({ status: "queued", lastError: error, runAt: new Date(Date.now() + delay), lockedAt: null })
    .where(eq(jobs.id, job.id));
  return "retry";
}

export async function queueDepth(db: DbOrTx = getDb()): Promise<number> {
  const [row] = await db.select({ n: count() }).from(jobs).where(eq(jobs.status, "queued"));
  return Number(row?.n ?? 0);
}

/** Jobs stuck in running after a crash go back to the queue. */
export async function recoverStuckJobs(olderThanMs = 5 * 60_000, db: DbOrTx = getDb()) {
  await db
    .update(jobs)
    .set({ status: "queued", lockedAt: null })
    .where(and(eq(jobs.status, "running"), lt(jobs.lockedAt, new Date(Date.now() - olderThanMs))));
}
