import { env } from "@/lib/env";
import { todayWAT } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { enqueue } from "./queue";

export const POLL_INTERVAL_MS = Number(process.env.GMAIL_POLL_MS ?? 5 * 60_000);

/**
 * Cron only inserts jobs. Bucketed dedupe keys make every tick idempotent, even across
 * restarts or two workers.
 */
export async function tickCron(now = new Date()): Promise<void> {
  const t = now.getTime();
  const hour = now.toISOString().slice(0, 13);
  const s = await getSettings();

  if (env.inboxSource === "gmail" && s.gmailRefreshTokenEnc) {
    await enqueue("gmail.sync", { trigger: "poll" }, { dedupeKey: `sync:poll:${Math.floor(t / POLL_INTERVAL_MS)}` });
    if (env.googlePubsubTopic) {
      const expiresSoon = !s.gmailWatchExpiresAt || s.gmailWatchExpiresAt.getTime() - t < 2 * 86_400_000;
      if (expiresSoon) await enqueue("gmail.renew_watch", {}, { dedupeKey: `renew:${todayWAT(now)}` });
    }
  }
  await enqueue("schedule.due_check", {}, { dedupeKey: `due:${hour}` });
  await enqueue("intent.expire", {}, { dedupeKey: `expire:${Math.floor(t / (5 * 60_000))}` });
  // Sunday 17:00 UTC = 18:00 WAT.
  if (now.getUTCDay() === 0 && now.getUTCHours() >= 17) {
    await enqueue("digest.weekly", {}, { dedupeKey: `digest:${now.toISOString().slice(0, 10)}` });
  }
}
