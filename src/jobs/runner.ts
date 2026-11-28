import { and, eq, lte, sql, count } from "drizzle-orm";
import { getDb } from "@/db/client";
import { jobs } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { isPaused } from "@/lib/settings";
import { getNotifier } from "@/telegram/notifier";
import { markSkippedPaused, reportError } from "@/monitor/heartbeat";
import { claimNext, completeJob, failJob, releaseJob } from "./queue";
import { PausedDuringJob, runJob } from "./handlers";

let lastPausedLog = 0;

/**
 * Run at most one job. The kill switch is checked before every job: while paused nothing
 * is claimed and jobs stay queued.
 */
export async function runOnce(): Promise<"paused" | "idle" | "ran"> {
  const db = getDb();
  if (await isPaused(db)) {
    const [ready] = await db
      .select({ n: count() })
      .from(jobs)
      .where(and(eq(jobs.status, "queued"), lte(jobs.runAt, sql`now()`)));
    if (Number(ready?.n ?? 0) > 0 && Date.now() - lastPausedLog > 60_000) {
      lastPausedLog = Date.now();
      await logEvent("run.skipped_paused", "system", null, { readyJobs: Number(ready?.n ?? 0) });
      await markSkippedPaused();
    }
    return "paused";
  }
  lastPausedLog = 0;

  const job = await claimNext(db);
  if (!job) return "idle";
  try {
    await runJob(job);
    await completeJob(job.id, db);
  } catch (err) {
    if (err instanceof PausedDuringJob) {
      await releaseJob(job.id, db);
      return "ran";
    }
    const message = err instanceof Error ? err.message : String(err);
    reportError(`${job.kind}#${job.id}: ${message}`);
    const result = await failJob(job, message.slice(0, 500), db);
    await logEvent(result === "dead" ? "job.dead" : "job.failed", "system", String(job.id), { kind: job.kind, tries: job.tries, error: message.slice(0, 500) });
    if (result === "dead") {
      await getNotifier()
        .send(`Billwise job ${job.kind} failed ${job.tries} times and stopped. Check the status page.`)
        .catch(() => null);
    }
  }
  return "ran";
}

/** Drain everything that is ready now (used by scripts, tests and the Trap Pack). */
export async function drain(max = 500): Promise<number> {
  let n = 0;
  while (n < max) {
    const r = await runOnce();
    if (r !== "ran") break;
    n++;
  }
  return n;
}
