import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { closeDb } from "@/db/client";
import { env } from "@/lib/env";
import { logEvent } from "@/lib/audit";
import { getSettings } from "@/lib/settings";
import { getPaystack } from "@/payments/paystack";
import { recoverStuckJobs } from "@/jobs/queue";
import { runOnce } from "@/jobs/runner";
import { tickCron } from "@/jobs/cron";
import { initIntegrations, readHeartbeat, reportError, reportIntegration, writeHeartbeat } from "@/monitor/heartbeat";
import { createBot, setBotCommands, telegramConfigured } from "@/telegram/bot";

/**
 * Billwise worker: job runner, Gmail poller and cron, Telegram bot (long polling),
 * payment executor, and a Hono server for /healthz. No migrations on boot (D14).
 */

// Test-mode lock: refuse to start with anything but an sk_test_ key.
const paystack = getPaystack();
console.log(`[worker] paystack mode: ${paystack.mode}, inbox: ${env.inboxSource}`);
if (!process.env.APPROVAL_SECRET || process.env.APPROVAL_SECRET.length < 32) throw new Error("APPROVAL_SECRET must be 32+ chars");

initIntegrations();
let stopping = false;

async function safe(name: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    const cause = err instanceof Error && err.cause instanceof Error ? ` (cause: ${err.cause.message})` : "";
    const msg = (err instanceof Error ? err.message.split("\n")[0]! : String(err)) + cause;
    reportError(`${name}: ${msg}`);
    console.error(`[worker] ${name} failed:`, msg);
  }
}

async function jobLoop() {
  while (!stopping) {
    let result: string = "idle";
    await safe("job", async () => {
      result = await runOnce();
    });
    await new Promise((r) => setTimeout(r, result === "ran" ? 50 : 1000));
  }
}

async function main() {
  await getSettings(); // fails fast if the database is unreachable or not migrated
  await recoverStuckJobs();
  await writeHeartbeat();
  await logEvent("worker.started", "system", null, { inbox: env.inboxSource, paystack: paystack.mode, telegram: telegramConfigured() });

  setInterval(() => void safe("heartbeat", writeHeartbeat), 30_000);
  setInterval(() => void safe("cron", () => tickCron()), 30_000);
  void safe("cron", () => tickCron());
  void jobLoop();

  if (telegramConfigured()) {
    const bot = createBot(env.telegramToken, env.telegramOwnerChatId);
    try {
      const me = await bot.api.getMe();
      await setBotCommands(bot);
      reportIntegration("telegram", `ok (@${me.username})`);
      void bot.start({ drop_pending_updates: false, allowed_updates: ["message", "callback_query"] }).catch((err) => {
        reportIntegration("telegram", `error: ${String(err).slice(0, 120)}`);
      });
      process.once("SIGINT", () => void bot.stop());
      process.once("SIGTERM", () => void bot.stop());
    } catch (err) {
      reportIntegration("telegram", `error: ${String(err).slice(0, 120)}`);
    }
  }
  if (env.groqKey) reportIntegration("groq", "configured");
  if (paystack.mode === "test") {
    const s = await getSettings();
    reportIntegration("paystack", s.paystackAuthCode ? `test key, card ****${s.paystackCardLast4 ?? ""}` : "test key, no card authorized yet");
  }
  await writeHeartbeat();

  const app = new Hono();
  app.get("/healthz", async (c) => {
    const hb = await readHeartbeat().catch(() => null);
    const age = hb ? (Date.now() - hb.at.getTime()) / 1000 : Infinity;
    const ok = age < 90;
    return c.json({ ok, heartbeatAgeSeconds: Math.round(age), integrations: hb?.integrations ?? {} }, ok ? 200 : 503);
  });
  const port = Number(process.env.PORT ?? process.env.WORKER_PORT ?? 8787);
  serve({ fetch: app.fetch, port });
  console.log(`[worker] running. /healthz on :${port}`);
}

async function shutdown() {
  stopping = true;
  await closeDb().catch(() => undefined);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

main().catch((err) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});
