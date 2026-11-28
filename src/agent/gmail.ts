import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bills, heartbeat } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { decrypt, encrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { getSettings, updateSettings } from "@/lib/settings";
import { enqueue } from "@/jobs/queue";
import type { InboundEmail } from "./types";
import { htmlToText } from "./text";

/** Gmail with the gmail.readonly scope only (D2). Plain fetch, no SDK. */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export class GmailError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export function authUrl(state: string): string {
  const q = new URLSearchParams({
    client_id: env.googleClientId,
    redirect_uri: env.googleRedirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE + " email",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: env.googleClientId, client_secret: env.googleClientSecret, ...params }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; id_token?: string };
  if (!res.ok || !body.access_token) throw new GmailError(`oauth: ${body.error ?? res.status}`, res.status);
  return body;
}

export async function exchangeCode(code: string) {
  const tokens = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: env.googleRedirectUri });
  if (tokens.scope && !tokens.scope.split(" ").includes(GMAIL_SCOPE)) throw new GmailError("gmail.readonly scope not granted", 403);
  if (tokens.scope && /gmail\.(modify|send|compose|insert)|mail\.google\.com/.test(tokens.scope)) {
    throw new GmailError("Refusing broader Gmail scopes than gmail.readonly", 403);
  }
  if (!tokens.refresh_token) throw new GmailError("No refresh token returned. Remove the app's access and reconnect.", 400);
  await updateSettings({ gmailRefreshTokenEnc: encrypt(tokens.refresh_token) });
  accessCache = { token: tokens.access_token!, until: Date.now() + (tokens.expires_in ?? 3000) * 1000 - 60_000 };
  return tokens;
}

let accessCache: { token: string; until: number } | undefined;

async function accessToken(): Promise<string> {
  if (accessCache && accessCache.until > Date.now()) return accessCache.token;
  const s = await getSettings();
  if (!s.gmailRefreshTokenEnc) throw new GmailError("Gmail is not connected", 401);
  const tokens = await tokenRequest({ refresh_token: decrypt(s.gmailRefreshTokenEnc), grant_type: "refresh_token" });
  accessCache = { token: tokens.access_token!, until: Date.now() + (tokens.expires_in ?? 3000) * 1000 - 60_000 };
  return accessCache.token;
}

async function gmail<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await accessToken();
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new GmailError(`gmail ${path.split("?")[0]}: ${res.status}`, res.status);
  return (await res.json()) as T;
}

export async function getProfile() {
  return gmail<{ emailAddress: string; historyId: string }>("profile");
}

/** users.watch on INBOX to the Pub/Sub topic. Expires after 7 days; the worker renews daily. */
export async function startWatch(): Promise<{ historyId: string; expiration: string }> {
  if (!env.googlePubsubTopic) throw new GmailError("GOOGLE_PUBSUB_TOPIC not set", 400);
  const res = await gmail<{ historyId: string; expiration: string }>("watch", {
    method: "POST",
    body: JSON.stringify({ topicName: env.googlePubsubTopic, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }),
  });
  const s = await getSettings();
  await updateSettings({
    gmailWatchExpiresAt: new Date(Number(res.expiration)),
    ...(s.gmailHistoryId ? {} : { gmailHistoryId: res.historyId }),
  });
  await logEvent("gmail.watch_started", "system", null, { expiration: new Date(Number(res.expiration)).toISOString() });
  return res;
}

type GmailPart = { mimeType?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: GmailPart[] };

function collectParts(part: GmailPart, out: { text: string[]; html: string[] }) {
  if (part.body?.data) {
    const data = Buffer.from(part.body.data, "base64url").toString("utf8");
    if (part.mimeType === "text/plain") out.text.push(data);
    else if (part.mimeType === "text/html") out.html.push(data);
  }
  for (const p of part.parts ?? []) collectParts(p, out);
}

export async function fetchMessage(id: string): Promise<InboundEmail> {
  const msg = await gmail<{ id: string; internalDate: string; payload: GmailPart }>(`messages/${encodeURIComponent(id)}?format=full`);
  const header = (n: string) => msg.payload.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? "";
  const parts = { text: [] as string[], html: [] as string[] };
  collectParts(msg.payload, parts);
  const html = parts.html.join("\n");
  const text = parts.text.join("\n").trim() || htmlToText(html);
  return {
    id: msg.id,
    source: "gmail",
    from: header("from"),
    to: header("to"),
    subject: header("subject"),
    date: new Date(Number(msg.internalDate)).toISOString(),
    text,
    html: html || undefined,
  };
}

async function markPoll() {
  await getDb().update(heartbeat).set({ lastPollAt: new Date() }).where(eq(heartbeat.id, 1));
}

/**
 * gmail.sync: history.list from the stored historyId, one email.process job per new message.
 * If the historyId is too old (404), fall back to messages.list for the last 7 days.
 */
export async function gmailSync(trigger: string): Promise<{ enqueued: number; fallback: boolean }> {
  const s = await getSettings();
  if (!s.gmailRefreshTokenEnc) return { enqueued: 0, fallback: false };
  let enqueued = 0;
  const add = async (id: string) => {
    if (await enqueue("email.process", { messageId: id, source: "gmail", mode: "live" }, { dedupeKey: `email:${id}` })) enqueued++;
  };

  if (!s.gmailHistoryId) {
    const profile = await getProfile();
    await updateSettings({ gmailHistoryId: profile.historyId });
    await markPoll();
    return { enqueued: 0, fallback: false };
  }

  let latest = s.gmailHistoryId;
  let pageToken: string | undefined;
  try {
    do {
      const q = new URLSearchParams({ startHistoryId: s.gmailHistoryId, historyTypes: "messageAdded", labelId: "INBOX", maxResults: "100" });
      if (pageToken) q.set("pageToken", pageToken);
      const page = await gmail<{ history?: { messagesAdded?: { message: { id: string } }[] }[]; historyId: string; nextPageToken?: string }>(`history?${q}`);
      for (const h of page.history ?? []) for (const m of h.messagesAdded ?? []) await add(m.message.id);
      latest = page.historyId ?? latest;
      pageToken = page.nextPageToken;
    } while (pageToken);
  } catch (err) {
    if (!(err instanceof GmailError && err.status === 404)) throw err;
    await logEvent("gmail.history_stale", "system", null, { historyId: s.gmailHistoryId });
    const ids = await listMessages("newer_than:7d in:inbox", 200);
    for (const id of ids) await add(id);
    latest = (await getProfile()).historyId;
    await updateSettings({ gmailHistoryId: latest });
    await markPoll();
    await logEvent("gmail.synced", "system", null, { trigger, enqueued, fallback: true });
    return { enqueued, fallback: true };
  }
  // The cursor only moves forward, and only after every message is queued.
  if (BigInt(latest) > BigInt(s.gmailHistoryId)) await updateSettings({ gmailHistoryId: latest });
  await markPoll();
  await logEvent("gmail.synced", "system", null, { trigger, enqueued, historyId: latest });
  return { enqueued, fallback: false };
}

async function listMessages(q: string, max: number): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ q, maxResults: "100" });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await gmail<{ messages?: { id: string }[]; nextPageToken?: string }>(`messages?${params}`);
    ids.push(...(page.messages ?? []).map((m) => m.id));
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < max);
  return ids.slice(0, max);
}

/**
 * gmail.backfill: once after connect, 90 days, oldest first, in history mode.
 * Builds bill history and expected amounts; never creates intents for past dates.
 */
export async function gmailBackfill(): Promise<number> {
  const all = await getDb().select().from(bills);
  const senders = all.flatMap((b) => b.senders).map((d) => `from:${d}`);
  const q = `newer_than:90d {${senders.join(" ")} subject:renewal subject:receipt subject:invoice subject:subscription subject:payment}`;
  const ids = (await listMessages(q, 300)).reverse(); // messages.list is newest first
  const base = Date.now();
  let n = 0;
  for (const [i, id] of ids.entries()) {
    const job = await enqueue(
      "email.process",
      { messageId: id, source: "gmail", mode: "backfill" },
      { dedupeKey: `email:${id}`, runAt: new Date(base + i * 50) },
    );
    if (job) n++;
  }
  await logEvent("gmail.backfill_queued", "system", null, { messages: n, query: q });
  return n;
}
