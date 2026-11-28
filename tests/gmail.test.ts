import { afterEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { jobs, settings } from "@/db/schema";
import { encrypt } from "@/lib/crypto";
import { gmailSync } from "@/agent/gmail";
import { setupTestDb, type TestEnv } from "./helpers";

let t: TestEnv | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  vi.restoreAllMocks();
});

function mockGoogle(handler: (url: URL) => { status?: number; body: unknown }) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    const r = handler(url);
    return Response.json(r.body, { status: r.status ?? 200 });
  });
}

test("history cursor advances once and duplicate message ids are queued once", async () => {
  t = await setupTestDb();
  await t.db.update(settings).set({ gmailRefreshTokenEnc: encrypt("1//rt"), gmailHistoryId: "100" });
  mockGoogle((url) => {
    expect(url.pathname).toBe("/gmail/v1/users/me/history");
    return {
      body: {
        historyId: "150",
        history: [{ messagesAdded: [{ message: { id: "m1" } }, { message: { id: "m2" } }] }, { messagesAdded: [{ message: { id: "m1" } }] }],
      },
    };
  });
  expect(await gmailSync("push")).toMatchObject({ enqueued: 2 });
  expect((await t.db.select().from(settings))[0]!.gmailHistoryId).toBe("150");
  // A repeated push (Pub/Sub redelivery) queues nothing new.
  expect(await gmailSync("poll")).toMatchObject({ enqueued: 0 });
  const queued = await t.db.select().from(jobs).where(eq(jobs.kind, "email.process"));
  expect(queued.map((j) => j.dedupeKey).sort()).toEqual(["email:m1", "email:m2"]);
});

test("the cursor never moves backwards", async () => {
  t = await setupTestDb();
  await t.db.update(settings).set({ gmailRefreshTokenEnc: encrypt("1//rt"), gmailHistoryId: "500" });
  mockGoogle(() => ({ body: { historyId: "400", history: [] } }));
  await gmailSync("poll");
  expect((await t.db.select().from(settings))[0]!.gmailHistoryId).toBe("500");
});

test("a stale historyId (404) falls back to messages.list for 7 days", async () => {
  t = await setupTestDb();
  await t.db.update(settings).set({ gmailRefreshTokenEnc: encrypt("1//rt"), gmailHistoryId: "1" });
  mockGoogle((url) => {
    if (url.pathname.endsWith("/history")) return { status: 404, body: { error: { code: 404 } } };
    if (url.pathname.endsWith("/messages")) {
      expect(url.searchParams.get("q")).toContain("newer_than:7d");
      return { body: { messages: [{ id: "a" }, { id: "b" }] } };
    }
    if (url.pathname.endsWith("/profile")) return { body: { emailAddress: "o@example.com", historyId: "900" } };
    return { status: 500, body: {} };
  });
  expect(await gmailSync("poll")).toMatchObject({ enqueued: 2, fallback: true });
  expect((await t.db.select().from(settings))[0]!.gmailHistoryId).toBe("900");
});
