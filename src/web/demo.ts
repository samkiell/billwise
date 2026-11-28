import { fixtureToEmail, loadFixture } from "@/agent/fixtures";
import { logEvent } from "@/lib/audit";
import { enqueue } from "@/jobs/queue";

/** Queue a fixture email as an email.process job, exactly like a Gmail message. */
export async function queueFixture(name: string) {
  const email = fixtureToEmail(loadFixture(name));
  const job = await enqueue("email.process", { messageId: email.id, source: "fixture", mode: "live", email }, { dedupeKey: `email:${email.id}` });
  await logEvent("demo.fixture_sent", "owner", email.id, { fixture: name });
  return { queued: Boolean(job), messageId: email.id };
}
