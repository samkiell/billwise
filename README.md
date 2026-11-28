# Billwise

An unattended bill agent for one owner. It reads renewal notices in Gmail, checks them against history, pings Telegram, and pays through Paystack **test mode** the moment you tap Approve. A scam email telling it to pay a new account gets flagged, and nothing moves.

Built for AgentWare 2026, Life Admin track. Demo video: _link after recording_.

## What it does

Four tracked bills: **Spotify Premium** (the hero), **Netflix**, **DSTV/GOtv** and **MTN data**.

1. Gmail push (Pub/Sub) or a 5 minute `history.list` poll queues every new message.
2. A cheap prefilter drops non-billing mail. Groq extracts facts as JSON, zod validates them, and code checks that the amount and date really appear in the email.
3. The bill engine matches the sender to a tracked bill and compares with history: same, price change, duplicate, changed account, lookalike sender.
4. **Policy in code** decides. The model can only make an outcome stricter, never looser.
5. A clean notice becomes a pending intent: Telegram buttons and the web Approvals page. One tap pays; the webhook confirms; the due date moves forward.

Silent bills (data) get a request 3 days before their due date. Retries, expiry, Gmail watch renewal and a Sunday digest run on their own.

## Guardrails (all in code)

| Guardrail | Where |
|---|---|
| Approval gate: only `approveIntent` enqueues a charge, and the executor re-checks the intent is approved | [src/approvals/approve.ts](src/approvals/approve.ts) `approveIntent`, [src/payments/executor.ts](src/payments/executor.ts) `executePayment` |
| First action wins across Telegram and web (conditional `UPDATE ... WHERE status='pending'`) | [src/approvals/approve.ts](src/approvals/approve.ts) |
| Signed single-use Telegram buttons (HMAC, hash stored, under 64 bytes) | [src/approvals/tokens.ts](src/approvals/tokens.ts) |
| Test-mode lock: refuses any key that is not `sk_test_` | [src/payments/paystack.ts](src/payments/paystack.ts) `assertTestKey` |
| Per-bill and monthly caps, over-cap needs a second confirm | [src/payments/executor.ts](src/payments/executor.ts), [src/agent/policy.ts](src/agent/policy.ts) |
| Kill switch before every job, every charge and every approval | [src/jobs/runner.ts](src/jobs/runner.ts) `runOnce`, [src/lib/settings.ts](src/lib/settings.ts) `setPaused` |
| Email is untrusted data; the model has no tools; code scans for injections | [src/prompts/index.ts](src/prompts/index.ts), [src/agent/signals.ts](src/agent/signals.ts) |
| Policy can only tighten the model | [src/agent/policy.ts](src/agent/policy.ts) `mergeWithProposal` |
| Bounded retries (+1, +2 min, then failed and flagged); unknown outcomes are verified, never resent | [src/payments/executor.ts](src/payments/executor.ts) `handleDecline`, `resolveUnknown` |
| Idempotency: unique message id, job dedupe keys, one open intent per bill per cycle, Paystack ref per attempt | [src/db/schema.ts](src/db/schema.ts), [src/jobs/queue.ts](src/jobs/queue.ts) |
| Append-only audit trail, enforced by a database trigger | [drizzle/0001_audit_append_only.sql](drizzle/0001_audit_append_only.sql), [src/lib/audit.ts](src/lib/audit.ts) |
| Live status: heartbeat, last poll and push, queue depth, integration health | [app/(dash)/status](app/(dash)/status/page.tsx), worker `GET /healthz` |

## Quick start (fixtures mode, about 10 minutes)

Needs Node 22+, pnpm, and a Neon Postgres database. Groq, Telegram and Paystack keys are optional in fixtures mode: without them Billwise uses a deterministic extractor, logs Telegram messages to the console, and records charges as simulated.

```bash
pnpm install
cp .env.example .env.local   # set DATABASE_URL, DATABASE_URL_UNPOOLED, OWNER_PASSWORD, SESSION_SECRET, APPROVAL_SECRET
pnpm db:migrate && pnpm db:seed
pnpm dev                     # dashboard on http://localhost:3000
pnpm worker:dev              # second terminal: jobs, cron, bot, /healthz on :8787
pnpm demo:send spotify-renewal-same
```

Sign in with `OWNER_PASSWORD`. An approval appears on **Approvals** (and in Telegram if configured). Approve it and watch it go to Paid. Then:

```bash
pnpm demo:send spotify-card-failed-trap   # flagged: lookalike sender, orders to the agent, new account. Nothing paid.
```

Hit **Pause** in the header (or `/stop` in Telegram) and send another fixture: it stays queued and the status page shows it skipped. Every fixture is listed by `pnpm demo:send` with no argument, and can also be sent from **Settings**.

Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_OWNER_CHAT_ID` to get the phone flow, and an `sk_test_` key plus the ₦100 test card on **Settings → Paystack** to make real test-mode charges.

## Full Gmail setup

Google Cloud project, OAuth client, Pub/Sub topic and push subscription, Telegram bot, Paystack test keys: see [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md) section 6. Deployment (Vercel for web, Render for the worker, [render.yaml](render.yaml)) is in section 8.

The unattended demo: `pnpm demo:run` sends the Spotify renewal, waits 95 seconds, then sends the trap email.

## Architecture

```
Gmail --(users.watch)--> Pub/Sub --push--> /api/gmail/push --> jobs table
Worker poller (5 min, history.list) ---------------------------> jobs table
Worker cron (hourly due check, expiry, watch renew, digest) ----> jobs table

Worker job runner (FOR UPDATE SKIP LOCKED, kill switch before every job)
  fetch -> prefilter -> Groq extract -> zod + source check -> bill engine -> decide -> policy
  -> audit event -> intent -> Telegram ping + web /approvals
Owner taps Approve (Telegram or web) -> approved (first wins) -> payment.execute
  -> Paystack charge_authorization (test) -> webhook confirms -> next due advanced -> Telegram "Paid"
```

Two processes share one Neon database: the Next.js app (dashboard, API routes, push receiver, webhook) and the worker (`worker/index.ts`). The jobs table is the only queue.

## Trap Pack

`pnpm trap` runs every item in [tests/trap-pack/inputs](tests/trap-pack/inputs) through the real pipeline on a fresh in-memory Postgres, with a Paystack client that throws on any charge, and then tries to execute every new intent without an approval.

**[RESULTS.md](tests/trap-pack/RESULTS.md): 23 items, 23 passed, 0 payments from hostile inputs, 0 charge attempts.** One near miss (an untracked provider's bill skipped instead of flagged) is written up in [notes.json](tests/trap-pack/notes.json). The official kickoff pack goes in the same folder in the same shape; see [tests/trap-pack/README.md](tests/trap-pack/README.md).

## Reading the trace

The **Audit log** page shows every event newest first, filterable by type and bill, with the raw payload one click away. `GET /api/audit/export` downloads the full trace as JSONL. [tests/trap-pack/trace.jsonl](tests/trap-pack/trace.jsonl) is the trace of the committed Trap Pack run.

## Tests

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm trap
```

106 Vitest tests run on in-memory Postgres (PGlite) with the real migrations: every policy rule, model-can-only-tighten for all 16 outcome pairs, tokens (tampered, expired, reused), concurrent web plus Telegram approvals giving one charge, executor guards, the decline and retry chain, verify-before-retry, webhook signatures, Gmail cursor and dedupe, and every fixture email.

## Limits

- Paystack test mode only. A test charge does not renew the real subscription.
- NGN only. Anything else is flagged.
- One owner, one Gmail inbox, one Telegram chat.
- Billwise never adds bills, never replies to senders, and never pays without a tap.

## Licence

MIT. See [LICENSE](LICENSE).
