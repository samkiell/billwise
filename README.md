# Billwise

Billwise watches for recurring bill notices, flags suspicious changes, and asks for approval before any Paystack test charge. Built for Agentware's Life Admin track.

## Try it locally

Requires Node.js 24 or newer.

```sh
npm ci
npm run dev
```

Open http://localhost:3000. Click **Send renewal** to queue a Spotify fixture, then approve it to record a simulated payment. Click **Send suspicious notices** to exercise the same policy against lookalike domains, embedded instructions, and changed payment details. The audit log records every decision and exports JSONL. Use Pause agent to stop processing. Start the demo with a fresh database path to replay it from scratch.

```sh
npm test
npm run trap
npm run build
```

The trap command runs local fixtures. The organisers' Trap Pack is a separate input and its results are pending.

## Gmail, Telegram and Paystack test mode

Copy `.env.example` to `.env.local`. Run `npm run dev` and `npm run worker` from the same directory, sharing one SQLite database on a persistent local disk. In Gmail mode the dashboard requires an owner password and a random secret of at least 32 characters.

- Provide a Gmail OAuth refresh token granted only `gmail.readonly`. Set `INBOX_SOURCE=gmail` and configure Groq. The worker polls every five minutes and sends matching email subject and plain-text body to the configured Groq model. Use a dedicated test inbox for the demo.
- For Telegram, configure a bot token and the numeric ID of the owner's private chat, then start the bot from that chat. Telegram sends approval buttons and flags. The web and Telegram paths share one approval state. `/stop` pauses processing.
- To exercise Paystack, supply an `sk_test_` key, a test customer email and a reusable authorization from that same Paystack test account. Gmail notices can produce an approval only after strict sender and source-field checks. The executor accepts test keys only. A Paystack test charge does not renew the provider subscription.
- Unknown gateway results are put in review with no automatic retry. If the worker stops mid-request, inspect the reference in the Paystack test dashboard before taking further action.

## Current limits

The local version uses SQLite on one host. Gmail uses polling. Pub/Sub, dedicated history cursors, browser OAuth onboarding, due-date scheduling, automated Paystack reconciliation, weekly digests and hosting are pending. Live integrations require test credentials and have not been verified end to end. Amount and date verification currently requires a naira amount and ISO date in the plain-text notice. See [AGENT.md](AGENT.md) and [SAFETY.md](SAFETY.md).

For an unattended local intake run, start the dashboard against a fresh database and run `npm run demo` against the same database. The script delivers the renewal and suspicious notices on a timer. Preparing or flagging notices requires no operator input. Approving a simulated payment remains a separate owner action.
