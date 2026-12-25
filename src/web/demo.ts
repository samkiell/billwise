import { fixtureToEmail, loadFixture } from "@/agent/fixtures";
import { logEvent } from "@/lib/audit";
import { isPaused } from "@/lib/settings";
import { enqueue } from "@/jobs/queue";

/**
 * Queue a fixture email as an email.process job, exactly like a Gmail message.
 * `paused` is reported because the worker claims nothing while the kill switch
 * is on: the job stays queued (it is not lost) and runs after resume. A
 * fixture that sits in the queue table is almost always this, or no worker
 * running against the same database.
 */
export async function queueFixture(name: string) {
  const email = fixtureToEmail(loadFixture(name));
  const job = await enqueue("email.process", { messageId: email.id, source: "fixture", mode: "live", email }, { dedupeKey: `email:${email.id}` });
  const paused = await isPaused();
  await logEvent("demo.fixture_sent", "owner", email.id, { fixture: name, queued: Boolean(job), paused });
  return { queued: Boolean(job), jobId: job?.id ?? null, paused, messageId: email.id };
}
