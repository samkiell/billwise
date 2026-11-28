import { z } from "zod";
import type { Job } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { processEmail, runDueCheck } from "@/agent/pipeline";
import { expireIntents, sendDigest } from "@/agent/maintenance";
import { fetchMessage, gmailBackfill, gmailSync, startWatch, GmailError } from "@/agent/gmail";
import { executePayment, verifyJob } from "@/payments/executor";
import { reportIntegration } from "@/monitor/heartbeat";
import type { InboundEmail } from "@/agent/types";

const emailPayload = z.object({
  messageId: z.string(),
  source: z.enum(["gmail", "fixture"]),
  mode: z.enum(["live", "backfill"]).default("live"),
  email: z.custom<InboundEmail>().optional(),
});

export class PausedDuringJob extends Error {}

/** Run one claimed job. Throwing makes the runner retry it with backoff. */
export async function runJob(job: Job): Promise<unknown> {
  const p = job.payload as Record<string, unknown>;
  switch (job.kind) {
    case "email.process": {
      const payload = emailPayload.parse(p);
      let email: InboundEmail;
      if (payload.source === "fixture") {
        if (!payload.email) throw new Error("fixture job without email");
        email = payload.email;
      } else {
        try {
          email = await fetchMessage(payload.messageId);
          reportIntegration("gmail", "ok");
        } catch (err) {
          if (err instanceof GmailError && err.status === 404) {
            await logEvent("email.gone", "system", payload.messageId, {});
            return { status: "gone" };
          }
          reportIntegration("gmail", `error: ${String(err).slice(0, 120)}`);
          throw err;
        }
      }
      return processEmail(email, payload.mode);
    }
    case "gmail.sync":
      try {
        const r = await gmailSync(String(p.trigger ?? "poll"));
        reportIntegration("gmail", "ok");
        return r;
      } catch (err) {
        reportIntegration("gmail", err instanceof GmailError && err.status === 401 ? "auth_error: reconnect Gmail" : `error: ${String(err).slice(0, 120)}`);
        throw err;
      }
    case "gmail.backfill":
      return { queued: await gmailBackfill() };
    case "gmail.renew_watch":
      return startWatch();
    case "schedule.due_check":
      return runDueCheck();
    case "intent.expire":
      return { expired: await expireIntents() };
    case "payment.execute": {
      const { intentId, attempt } = z.object({ intentId: z.string().uuid(), attempt: z.number().int().min(1).max(3) }).parse(p);
      const outcome = await executePayment(intentId, attempt);
      if (outcome === "skipped_paused") throw new PausedDuringJob();
      return { outcome };
    }
    case "payment.verify": {
      const v = z.object({ intentId: z.string().uuid(), reference: z.string(), check: z.number().optional(), attempt: z.number().optional() }).parse(p);
      return { result: await verifyJob(v) };
    }
    case "digest.weekly":
      return { text: await sendDigest("weekly") };
    default:
      throw new Error(`Unknown job kind ${job.kind}`);
  }
}
