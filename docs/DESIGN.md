# Billwise: Design

System design first, then a short UI section. Decisions referenced as D1 to D14 are in DOCUMENTATION.md.

## 1. Architecture

```
Gmail --(users.watch)--> Pub/Sub --push--> Vercel /api/gmail/push --> jobs table
Worker poller (5 min, history.list) ---------------------------------> jobs table
Worker cron (hourly due check, daily watch renew, Sunday digest) ----> jobs table

Worker job runner (Render)
  fetch email -> prefilter -> Groq extract -> zod -> bill engine -> policy -> decision
  -> audit event -> (intent) Telegram ping + web /approvals
Owner taps Approve (Telegram or web) -> intent approved (first wins)
  -> executor -> Paystack charge_authorization (test)
  -> Vercel /api/paystack/webhook confirms -> bill.next_due advanced -> Telegram result
```

Two processes share one Neon database:
- web (Vercel): dashboard, API routes, Gmail push receiver, Paystack webhook, web approvals.
- worker (Render): job runner, Gmail poller, cron, Telegram bot (grammY long polling), payment executor, Hono server for /healthz.

The jobs table is the only queue. Push, poll and cron all just insert jobs, so every trigger takes the same path. Jobs are claimed with SELECT ... FOR UPDATE SKIP LOCKED.

## 2. Components

1. Gmail watcher (src/agent/gmail). OAuth with gmail.readonly. users.watch on INBOX; the push route verifies ?token=, decodes the Pub/Sub message ({emailAddress, historyId}) and inserts a gmail.sync job. gmail.sync calls history.list from settings.gmail_history_id, collects messagesAdded, inserts one email.process job per new message id, then saves the new historyId. If the stored historyId is too old (404), it falls back to messages.list for the last 7 days. The poller enqueues gmail.sync every 5 minutes. Backfill runs once on connect: messages.list with q "newer_than:90d" plus the sender and keyword filter, oldest first, in history mode (it builds bill history and never creates intents for past dates).

2. Prefilter (src/agent/prefilter). Cheap and deterministic. Keep a message if the sender domain is on a bill's sender list or the subject matches renewal|receipt|payment|due|subscription|invoice|price. Everything else is logged as email.skipped and dropped. This keeps Groq calls low.

3. Extractor (src/agent/extract). One Groq call per kept email using the extraction prompt. HTML is converted to text, then truncated to 8,000 characters. Output is parsed with zod. A parse failure or confidence under 0.7 gives classification ambiguous.

4. Bill engine (src/agent/engine). Matches provider to a bill, then compares with that bill's history. Produces a classification (normal, changed, suspicious, ambiguous, duplicate, unknown) and risk flags.

5. Agent decision (src/agent/decide). Calls Groq with the main agent prompt, passing the extraction, the engine result and the bill record. The model returns a proposed outcome and an owner_message. Then policy runs.

6. Policy (src/agent/policy). Pure function in code. It computes the strictest allowed outcome from the facts and merges it with the model's proposal. Order of strictness: flag > ignore > update_bill > create_intent. The final outcome is the stricter of the two. The model can never turn a flag into an intent.

7. Due scheduler (src/agent/schedule). Hourly. For each active bill with next_due within 3 days and no open intent this cycle, creates an intent from the stored expected_amount. This is how data/airtime and silent providers get paid.

8. Approval layer (src/approvals). One function approveIntent(id, via, token) used by both Telegram and web. It does a conditional update: UPDATE payment_intents SET status='approved' WHERE id=$1 AND status='pending' AND expires_at > now() RETURNING *. Zero rows means someone else won or it expired. The winner enqueues payment.execute and the loser's UI is edited to show who won.

9. Payment executor (src/payments). Runs only from a payment.execute job. Checks again in code: intent is approved, kill switch off, key starts with sk_test_, amount within caps unless over_cap was shown to the owner, currency NGN. Moves the intent to charging, then calls charge_authorization with reference bw_<intentId>_<attempt>.

10. Telegram bot (src/telegram). grammY in the worker. Middleware drops any chat that is not TELEGRAM_OWNER_CHAT_ID. Handles commands and callback queries.

11. Monitor (src/monitor). Heartbeat row every 30 seconds: last poll, last push, queue depth, integration status. The status page reads it.

12. Digest (src/agent/digest). Sunday 18:00 WAT: paid, due next 7 days, flagged, month spend versus cap.

## 3. Data model (Drizzle sketch)

Money is stored as integer kobo. Times are timestamptz.

```ts
export const intentStatus = pgEnum("intent_status", ["pending","approved","rejected","expired","charging","retry_wait","paid","failed"]);
export const actor = pgEnum("actor", ["agent","owner","system"]);
const ts = (n: string) => timestamp(n, { withTimezone: true });

export const bills = pgTable("bills", {
  id: text("id").primaryKey(),                 // spotify | netflix | dstv | data
  provider: text("provider").notNull(), plan: text("plan"),
  expectedAmountKobo: integer("expected_amount_kobo"), // learned by backfill, owner can edit
  currency: text("currency").notNull().default("NGN"),
  cycleDays: integer("cycle_days").notNull().default(30), nextDue: date("next_due"),
  accountRef: text("account_ref"),             // smartcard, phone, masked card
  senders: text("senders").array().notNull(),  // allowed sender domains
  capKobo: integer("cap_kobo"), active: boolean("active").notNull().default(true),
});

export const billEvents = pgTable("bill_events", {
  id: uuid("id").primaryKey().defaultRandom(), billId: text("bill_id").references(() => bills.id),
  gmailMessageId: text("gmail_message_id").unique(),
  source: text("source").notNull(),            // gmail | fixture | schedule | backfill
  fromAddr: text("from_addr"), subject: text("subject"), receivedAt: ts("received_at"),
  extracted: jsonb("extracted"), classification: text("classification").notNull(),
  riskFlags: text("risk_flags").array().notNull().default([]),
  snippet: text("snippet"), createdAt: ts("created_at").defaultNow(),
});

export const paymentIntents = pgTable("payment_intents", {
  id: uuid("id").primaryKey().defaultRandom(),
  billId: text("bill_id").notNull().references(() => bills.id), billEventId: uuid("bill_event_id"),
  cycleKey: text("cycle_key").notNull(),       // "spotify:2026-12"
  amountKobo: integer("amount_kobo").notNull(), currency: text("currency").notNull(), dueDate: date("due_date"),
  status: intentStatus("status").notNull().default("pending"),
  riskFlags: text("risk_flags").array().notNull().default([]), reason: text("reason").notNull(),
  tokenHash: text("token_hash").notNull(), approvedVia: text("approved_via"), decidedAt: ts("decided_at"),
  attempts: integer("attempts").notNull().default(0), paystackRef: text("paystack_ref"), lastError: text("last_error"),
  telegramMessageId: integer("telegram_message_id"),
  expiresAt: ts("expires_at").notNull(), createdAt: ts("created_at").defaultNow(),
}, (t) => [uniqueIndex("one_open_per_cycle").on(t.billId, t.cycleKey)
  .where(sql`status not in ('rejected','expired','failed')`)]);

export const events = pgTable("events", {      // audit trail, append-only
  id: bigserial("id", { mode: "number" }).primaryKey(),
  type: text("type").notNull(), actor: actor("actor").notNull(),
  subjectId: text("subject_id"), payload: jsonb("payload").notNull(), createdAt: ts("created_at").defaultNow(),
});

export const jobs = pgTable("jobs", {
  id: bigserial("id", { mode: "number" }).primaryKey(), kind: text("kind").notNull(),
  dedupeKey: text("dedupe_key").unique(),      // "email:<msgId>", "pay:<intentId>:<attempt>"
  payload: jsonb("payload").notNull(), runAt: ts("run_at").defaultNow(),
  status: text("status").notNull().default("queued"), // queued | running | done | dead
  tries: integer("tries").notNull().default(0), lastError: text("last_error"),
});

export const settings = pgTable("settings", {  // single row, id 1
  id: integer("id").primaryKey().default(1),
  agentPaused: boolean("agent_paused").notNull().default(false), pausedAt: ts("paused_at"),
  perBillCapKobo: integer("per_bill_cap_kobo").notNull(), monthlyCapKobo: integer("monthly_cap_kobo").notNull(),
  gmailRefreshTokenEnc: text("gmail_refresh_token_enc"), gmailHistoryId: text("gmail_history_id"),
  gmailWatchExpiresAt: ts("gmail_watch_expires_at"),
  paystackAuthCode: text("paystack_auth_code"), paystackCardLast4: text("paystack_card_last4"),
  simulateDeclineBillId: text("simulate_decline_bill_id"),
});

export const heartbeat = pgTable("heartbeat", { // single row, id 1
  id: integer("id").primaryKey().default(1), at: ts("at").notNull(),
  lastPollAt: ts("last_poll_at"), lastPushAt: ts("last_push_at"),
  queueDepth: integer("queue_depth").notNull().default(0),
  integrations: jsonb("integrations").notNull(), // { gmail, groq, telegram, paystack: "ok" | "error: ..." }
});
```

Audit append-only is enforced in the database: a migration revokes UPDATE and DELETE on events from the app role, or adds a trigger that raises on UPDATE or DELETE.

## 4. Data flow

Happy path, Spotify renewal:
1. Email arrives. Pub/Sub pushes. Web inserts gmail.sync (dedupe on historyId).
2. Worker checks agent_paused. If paused: log run.skipped_paused and stop, leaving jobs queued.
3. gmail.sync enqueues email.process with dedupe email:<messageId>.
4. Prefilter keeps it. Extractor returns provider spotify, amount, due date. zod passes.
5. Engine: sender matches, amount equals expected, no open intent for spotify:2026-12. Classification normal.
6. Decide plus policy: create_intent. Intent is pending, expires at the earlier of 24h or the due date end.
7. Telegram approval message with buttons, intent row visible on /approvals. Audit events at each step.
8. Owner taps Approve. approveIntent wins the conditional update. payment.execute is enqueued.
9. Executor charges. Paystack returns success. Intent goes to paid provisionally; the charge.success webhook confirms it. bill.nextDue moves forward by cycleDays and expectedAmount updates.
10. Telegram message is edited to "Paid" with the reference.

Decline and retry path (D8):
- Attempt 1 fails (status failed or a 4xx decline). Intent goes to retry_wait, attempts=1, payment.execute is enqueued with runAt now+1 min and dedupe pay:<id>:2.
- Attempt 2 fails: retry_wait, runAt now+1 min, dedupe pay:<id>:3.
- Attempt 3 fails: intent failed, flag event, Telegram "Payment failed 3 times for Spotify. Stopped. Check dashboard."
- Each retry re-checks the kill switch and approved state. A pause during retry_wait stops the chain.
- Network errors or 5xx without a Paystack reference are treated as unknown, not as declines: call GET /transaction/verify/:reference first, and only retry if verify says it did not succeed. This prevents double charges.
- If no webhook arrives in 10 minutes, a payment.verify job calls verify and settles the intent.

Flag path: ambiguous, suspicious, unknown provider, changed payment details or unsupported currency gives a bill_event with flags, an audit event and a Telegram flag notice. No intent and no buttons.

Expiry: an hourly job marks pending intents past expires_at as expired and edits the Telegram message.

## 5. Guardrails (all in code)

- Approval gate: the executor only runs from payment.execute, and payment.execute is only enqueued by approveIntent. The executor re-reads the intent and refuses anything not approved.
- Test mode lock: the executor throws at startup unless PAYSTACK_SECRET_KEY starts with sk_test_.
- Caps: per-bill (bill.capKobo or settings.perBillCapKobo) and monthly (sum of paid plus charging this calendar month in WAT). Over cap still creates the intent with over_cap, the message says so, and Approve shows a second confirm button.
- Kill switch: settings.agentPaused, checked by the job runner before every job, by the executor before every charge, and by approveIntent. Toggle from the web header, the Settings page, or /stop and /resume in Telegram. Pausing takes effect on the next job, under 2 seconds.
- Untrusted email: the extractor sees email text only inside delimiters, tools are never exposed to the model, and policy ignores anything the model says that is looser than the facts.
- Signed tokens: an approval token is HMAC-SHA256 over intentId.expiresAt.nonce using APPROVAL_SECRET. The DB stores a hash; it is single use. Telegram callback_data is "a:<intentId first 12 chars>:<nonce 16 chars>" (under 64 bytes) and checked against the hash.
- Idempotency: unique gmailMessageId, unique jobs.dedupeKey, one open intent per bill per cycle, Paystack reference per attempt, verify before retry.
- Audit trail: every observation, model call (hash of input, output), decision, message, approval and charge is an events row.

## 6. Policy rules (strictest wins)

- No amount or no due date, kind promo or other, or confidence under 0.7: flag ambiguous_not_a_due_notice.
- Suspicious signals instruction_to_agent, new_bank_account or mismatched_sender, or payment_instructions_present: flag.
- Account ref or merchant differs from the stored bill: flag payment_details_changed.
- Provider not a tracked bill: flag unknown_provider. Never add bills automatically.
- Currency other than NGN: flag unsupported_currency.
- Open or paid intent already exists for the cycle: ignore duplicate.
- Receipt for a payment made outside Billwise: update_bill (advance nextDue, record amount).
- Due date in the past during backfill: update_bill only.
- Otherwise create_intent, adding amount_changed when the amount differs from expected, and over_cap when caps would be exceeded.

## 7. API routes (web)

- POST /api/gmail/push: Pub/Sub receiver, token checked, returns 204 fast.
- GET /api/gmail/oauth/start, /api/gmail/oauth/callback: connect, watch, enqueue backfill.
- POST /api/paystack/webhook: verifies x-paystack-signature (HMAC-SHA512 of the raw body with the secret key); handles charge.success and charge.failed.
- GET /api/paystack/authorize/callback: saves the authorization code from the ₦100 setup charge.
- POST /api/intents/:id/approve, /api/intents/:id/reject: owner session, calls approveIntent.
- POST /api/settings/pause, /api/settings/resume. GET /api/status. GET /api/audit, /api/audit/export (JSONL).
- POST /api/internal/poll-now, POST /api/auth/login, /api/auth/logout.
- Worker (Hono): GET /healthz, 503 if the heartbeat is older than 90 seconds.

## 8. Jobs and cron

All jobs run in the worker. gmail.sync (on push, every 5 minutes, on poll-now), gmail.backfill (once after connect, 90 days), gmail.renew_watch (daily), email.process (one per message), schedule.due_check and intent.expire (hourly), payment.execute (on approval and retries), payment.verify (10 minutes after a charge with no webhook), digest.weekly (Sunday 17:00 UTC). Job failures that are not payment declines retry at 30s, 2m and 10m, then go dead with a Telegram alert.

## 9. UI

Visual direction: dark editorial. Calm, dense, readable, like a well-set financial page. One sharp accent, used only for the primary action and live state.
- Background #0E0F11, surface #16181B, raised #1E2024, border #2A2D32.
- Text #ECEAE4, muted #9A9C9F.
- Accent #D4F34A (chartreuse), for Approve, the live dot and the focus ring.
- Status: paid #4FB286, flagged #E7A93C, failed #E5534B. Always paired with a label, never color alone.
- Type: Instrument Serif for page titles and big amounts; Geist for UI text; Geist Mono for amounts, references and timestamps.
- Components: 1px borders, 8px radius, no shadows, no gradients, no glass. Tables with tight rows. Framer Motion only for row status changes and the pause toggle.

Screens:
- Overview: month spent versus cap, next three due bills, pending approvals, latest five audit lines, agent state pill (Running or Paused).
- Bills: the four bills with plan, expected amount, next due, last paid, and a 90 day history strip. Edit plan, amount, cap, account ref.
- Approvals: pending intents first, with amount, change note, flags, original email snippet and Approve or Reject. Then decided intents.
- Audit log: newest first, filter by type and bill, expand to raw payload, export JSONL.
- Status: heartbeat age, last poll, last push, queue depth, per-integration status, watch expiry, last error. Auto-refresh every 5 seconds.
- Settings: kill switch (large, top of page), caps, Gmail connect, Paystack card, Telegram chat check, simulate decline (dev only).
- A Pause button sits in the header on every screen.

States: empty ("No bills due this week."), loading (skeleton rows, no spinners), error (one line plus Retry), flagged (amber left border and the reason in plain words), paused (full-width amber banner "Billwise is paused. Nothing will run.").

Telegram flows:
- Approval: "Spotify Premium: ₦2,900 due Fri 4 Dec. Same as last month. Approve?" Buttons: Approve, Reject, Details. Approve edits the message to "Approved. Paying now." then "Paid. Ref bw_...".
- Over cap: a second "Yes, pay over cap" button after Approve.
- Flag: "Flagged: Spotify lookalike email. It asked to pay a new account. Nothing was paid. Review: <link>". No buttons.
- Web approved first: message edited to "Approved on web." Buttons removed.
- Commands: /status, /pending, /stop (instant, replies "Billwise paused. Nothing will run."), /resume (confirm button), /caps, /digest.

Copy tone: plain and short. State what happened, then what the owner can do. No exclamation marks, no emoji beyond a single status mark.
