import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { heartbeat, type Heartbeat } from "@/db/schema";
import { env } from "@/lib/env";
import { queueDepth } from "@/jobs/queue";

/** Integration health, kept in the worker's memory and written to the heartbeat row every 30 seconds. */
const integrations: Record<string, string> = {};

export function initIntegrations() {
  integrations.gmail = env.inboxSource === "gmail" ? "starting" : "fixtures mode";
  integrations.groq = env.groqKey ? "starting" : "not configured (deterministic extractor)";
  integrations.telegram = env.telegramToken && env.telegramOwnerChatId ? "starting" : "not configured";
  integrations.paystack = env.paystackSecret ? (env.paystackSecret.startsWith("sk_test_") ? "test key" : "error: not a test key") : "simulated (fixtures)";
}

export function reportIntegration(name: "gmail" | "groq" | "telegram" | "paystack", status: string) {
  integrations[name] = status.slice(0, 200);
}

let lastError: string | null = null;
export function reportError(e: string) {
  lastError = `${new Date().toISOString()} ${e}`.slice(0, 500);
}

export async function writeHeartbeat(): Promise<void> {
  const db = getDb();
  const depth = await queueDepth(db);
  const values = { at: new Date(), queueDepth: depth, integrations: { ...integrations }, ...(lastError ? { lastError } : {}) };
  await db
    .insert(heartbeat)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: heartbeat.id, set: values });
}

export async function markPush(): Promise<void> {
  const db = getDb();
  await db
    .insert(heartbeat)
    .values({ id: 1, at: new Date(0), lastPushAt: new Date(), integrations: {} })
    .onConflictDoUpdate({ target: heartbeat.id, set: { lastPushAt: new Date() } });
}

export async function markSkippedPaused(): Promise<void> {
  await getDb().update(heartbeat).set({ lastSkippedPausedAt: new Date() }).where(eq(heartbeat.id, 1));
}

export async function readHeartbeat(): Promise<Heartbeat | null> {
  const [row] = await getDb().select().from(heartbeat).where(eq(heartbeat.id, 1));
  return row ?? null;
}
