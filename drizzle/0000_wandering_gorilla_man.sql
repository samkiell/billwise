CREATE TYPE "public"."actor" AS ENUM('agent', 'owner', 'system');--> statement-breakpoint
CREATE TYPE "public"."intent_status" AS ENUM('pending', 'approved', 'rejected', 'expired', 'charging', 'retry_wait', 'paid', 'failed');--> statement-breakpoint
CREATE TABLE "bill_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" text,
	"gmail_message_id" text,
	"source" text NOT NULL,
	"from_addr" text,
	"subject" text,
	"received_at" timestamp with time zone,
	"extracted" jsonb,
	"classification" text NOT NULL,
	"outcome" text,
	"amount_kobo" integer,
	"risk_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"snippet" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_events_gmail_message_id_unique" UNIQUE("gmail_message_id")
);
--> statement-breakpoint
CREATE TABLE "bills" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"plan" text,
	"expected_amount_kobo" integer,
	"currency" text DEFAULT 'NGN' NOT NULL,
	"cycle_days" integer DEFAULT 30 NOT NULL,
	"next_due" date,
	"last_paid_at" timestamp with time zone,
	"account_ref" text,
	"senders" text[] NOT NULL,
	"cap_kobo" integer,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"actor" "actor" NOT NULL,
	"subject_id" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "heartbeat" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"last_poll_at" timestamp with time zone,
	"last_push_at" timestamp with time zone,
	"last_skipped_paused_at" timestamp with time zone,
	"queue_depth" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"integrations" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text,
	"payload" jsonb NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"locked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "payment_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" text NOT NULL,
	"bill_event_id" uuid,
	"cycle_key" text NOT NULL,
	"amount_kobo" integer NOT NULL,
	"currency" text NOT NULL,
	"due_date" date,
	"status" "intent_status" DEFAULT 'pending' NOT NULL,
	"risk_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"reason" text NOT NULL,
	"token_hash" text NOT NULL,
	"approved_via" text,
	"decided_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"paystack_ref" text,
	"last_error" text,
	"telegram_message_id" integer,
	"paid_at" timestamp with time zone,
	"webhook_confirmed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"agent_paused" boolean DEFAULT false NOT NULL,
	"paused_at" timestamp with time zone,
	"per_bill_cap_kobo" integer NOT NULL,
	"monthly_cap_kobo" integer NOT NULL,
	"gmail_refresh_token_enc" text,
	"gmail_history_id" text,
	"gmail_watch_expires_at" timestamp with time zone,
	"gmail_email" text,
	"paystack_auth_code" text,
	"paystack_card_last4" text,
	"simulate_decline_bill_id" text
);
--> statement-breakpoint
ALTER TABLE "bill_events" ADD CONSTRAINT "bill_events_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bill_events_bill_idx" ON "bill_events" USING btree ("bill_id","created_at");--> statement-breakpoint
CREATE INDEX "events_type_idx" ON "events" USING btree ("type");--> statement-breakpoint
CREATE INDEX "events_subject_idx" ON "events" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "jobs_ready_idx" ON "jobs" USING btree ("status","run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "one_open_per_cycle" ON "payment_intents" USING btree ("bill_id","cycle_key") WHERE status not in ('rejected','expired','failed');