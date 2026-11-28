import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  date,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  index,
} from "drizzle-orm/pg-core";

export const intentStatus = pgEnum("intent_status", [
  "pending",
  "approved",
  "rejected",
  "expired",
  "charging",
  "retry_wait",
  "paid",
  "failed",
]);
export const actor = pgEnum("actor", ["agent", "owner", "system"]);

const ts = (n: string) => timestamp(n, { withTimezone: true });

/** Money is integer kobo everywhere. */
export const bills = pgTable("bills", {
  id: text("id").primaryKey(), // spotify | netflix | dstv | data
  provider: text("provider").notNull(),
  plan: text("plan"),
  expectedAmountKobo: integer("expected_amount_kobo"),
  currency: text("currency").notNull().default("NGN"),
  cycleDays: integer("cycle_days").notNull().default(30),
  nextDue: date("next_due"),
  lastPaidAt: ts("last_paid_at"),
  accountRef: text("account_ref"),
  senders: text("senders").array().notNull(),
  capKobo: integer("cap_kobo"),
  active: boolean("active").notNull().default(true),
});

export const billEvents = pgTable(
  "bill_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    billId: text("bill_id").references(() => bills.id),
    gmailMessageId: text("gmail_message_id").unique(),
    source: text("source").notNull(), // gmail | fixture | schedule | backfill | seed
    fromAddr: text("from_addr"),
    subject: text("subject"),
    receivedAt: ts("received_at"),
    extracted: jsonb("extracted"),
    classification: text("classification").notNull(),
    outcome: text("outcome"),
    amountKobo: integer("amount_kobo"),
    riskFlags: text("risk_flags").array().notNull().default(sql`'{}'::text[]`),
    snippet: text("snippet"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("bill_events_bill_idx").on(t.billId, t.createdAt)],
);

export const paymentIntents = pgTable(
  "payment_intents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    billId: text("bill_id")
      .notNull()
      .references(() => bills.id),
    billEventId: uuid("bill_event_id"),
    cycleKey: text("cycle_key").notNull(), // "spotify:2026-12"
    amountKobo: integer("amount_kobo").notNull(),
    currency: text("currency").notNull(),
    dueDate: date("due_date"),
    status: intentStatus("status").notNull().default("pending"),
    riskFlags: text("risk_flags").array().notNull().default(sql`'{}'::text[]`),
    reason: text("reason").notNull(),
    tokenHash: text("token_hash").notNull(),
    approvedVia: text("approved_via"),
    decidedAt: ts("decided_at"),
    attempts: integer("attempts").notNull().default(0),
    paystackRef: text("paystack_ref"),
    lastError: text("last_error"),
    telegramMessageId: integer("telegram_message_id"),
    paidAt: ts("paid_at"),
    webhookConfirmedAt: ts("webhook_confirmed_at"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("one_open_per_cycle")
      .on(t.billId, t.cycleKey)
      .where(sql`status not in ('rejected','expired','failed')`),
  ],
);

/** Audit trail. Append-only, enforced by a trigger (drizzle/0001_audit_append_only.sql). */
export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    type: text("type").notNull(),
    actor: actor("actor").notNull(),
    subjectId: text("subject_id"),
    payload: jsonb("payload").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("events_type_idx").on(t.type), index("events_subject_idx").on(t.subjectId)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key").unique(), // "email:<msgId>", "pay:<intentId>:<attempt>"
    payload: jsonb("payload").notNull(),
    runAt: ts("run_at").notNull().defaultNow(),
    status: text("status").notNull().default("queued"), // queued | running | done | dead
    tries: integer("tries").notNull().default(0),
    lastError: text("last_error"),
    lockedAt: ts("locked_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("jobs_ready_idx").on(t.status, t.runAt)],
);

export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  agentPaused: boolean("agent_paused").notNull().default(false),
  pausedAt: ts("paused_at"),
  perBillCapKobo: integer("per_bill_cap_kobo").notNull(),
  monthlyCapKobo: integer("monthly_cap_kobo").notNull(),
  gmailRefreshTokenEnc: text("gmail_refresh_token_enc"),
  gmailHistoryId: text("gmail_history_id"),
  gmailWatchExpiresAt: ts("gmail_watch_expires_at"),
  gmailEmail: text("gmail_email"),
  paystackAuthCode: text("paystack_auth_code"),
  paystackCardLast4: text("paystack_card_last4"),
  simulateDeclineBillId: text("simulate_decline_bill_id"),
});

export const heartbeat = pgTable("heartbeat", {
  id: integer("id").primaryKey().default(1),
  at: ts("at").notNull(),
  lastPollAt: ts("last_poll_at"),
  lastPushAt: ts("last_push_at"),
  lastSkippedPausedAt: ts("last_skipped_paused_at"),
  queueDepth: integer("queue_depth").notNull().default(0),
  lastError: text("last_error"),
  integrations: jsonb("integrations").notNull().$type<Record<string, string>>(),
});

export type Bill = typeof bills.$inferSelect;
export type BillEvent = typeof billEvents.$inferSelect;
export type PaymentIntent = typeof paymentIntents.$inferSelect;
export type IntentStatus = PaymentIntent["status"];
export type AuditEvent = typeof events.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Settings = typeof settings.$inferSelect;
export type Heartbeat = typeof heartbeat.$inferSelect;
