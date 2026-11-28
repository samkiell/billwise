import Link from "next/link";
import { env } from "@/lib/env";
import { getSettings } from "@/lib/settings";
import { naira, timeWAT } from "@/lib/format";
import { listFixtures } from "@/agent/fixtures";
import { ActionButton, PauseToggle } from "@/components/client";
import { Badge, KV, PageTitle, Section } from "@/components/ui";
import { CapsForm, FixtureSender, SimulateDecline } from "@/components/settings-forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

const GMAIL_MESSAGES: Record<string, string> = {
  connected: "Gmail connected. The 90 day backfill is queued.",
  not_configured: "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first.",
  bad_state: "Sign-in check failed. Try again.",
  denied: "Google sign-in was cancelled.",
  error: "Could not connect Gmail. See the audit log.",
};

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const s = await getSettings();
  const fixtures = env.inboxSource === "fixtures" ? listFixtures() : [];
  const telegramOk = Boolean(env.telegramToken && env.telegramOwnerChatId);
  const keyMode = env.paystackSecret ? (env.paystackSecret.startsWith("sk_test_") ? "test" : "refused") : "simulated";

  return (
    <>
      <PageTitle title="Settings" />

      <section className={`card mb-4 flex flex-wrap items-center justify-between gap-4 px-5 py-5 ${s.agentPaused ? "border-flagged/60" : ""}`}>
        <div>
          <div className="font-serif text-[28px] leading-none">Kill switch</div>
          <p className="mt-1 max-w-xl text-[13px] text-muted">
            Pausing stops every job and every charge on the next job, in under 2 seconds. Approvals are refused while paused. Also available as /stop and /resume in
            Telegram, and in the header on every page.
          </p>
        </div>
        <PauseToggle paused={s.agentPaused} large />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Spending caps">
          <p className="row px-4 pt-3 text-[13px] text-muted">
            Over-cap requests still reach you, marked Over cap, and need a second confirm. The executor refuses anything over cap you did not confirm.
          </p>
          <CapsForm perBill={s.perBillCapKobo} monthly={s.monthlyCapKobo} />
        </Section>

        <Section title="Gmail" action={s.gmailRefreshTokenEnc ? <Badge tone="paid">Connected</Badge> : <Badge>Not connected</Badge>}>
          {q.gmail && <p className="row px-4 py-2 text-[13px] text-flagged">{GMAIL_MESSAGES[q.gmail] ?? q.gmail}</p>}
          <KV k="Inbox source" v={env.inboxSource} />
          <KV k="Account" v={s.gmailEmail ?? "—"} />
          <KV k="Scope" v="gmail.readonly" />
          <KV k="Watch expires" v={s.gmailWatchExpiresAt ? timeWAT(s.gmailWatchExpiresAt) : "—"} />
          <div className="row flex gap-2 px-4 py-3">
            <a href="/api/gmail/oauth/start" className="btn">
              {s.gmailRefreshTokenEnc ? "Reconnect Gmail" : "Connect Gmail"}
            </a>
            <ActionButton url="/api/internal/poll-now" label="Poll now" done="Queued" />
          </div>
        </Section>

        <Section title="Paystack (test mode only)" action={<Badge tone={keyMode === "refused" ? "failed" : "paid"}>{keyMode === "test" ? "sk_test_ key" : keyMode === "simulated" ? "Simulated" : "Key refused"}</Badge>}>
          <KV k="Card" v={s.paystackCardLast4 ? `****${s.paystackCardLast4}` : "Not authorized"} />
          <KV k="Charges" v="NGN only, after your approval" mono={false} />
          <div className="row px-4 py-3">
            <Link href="/settings/payment" className="btn">
              {s.paystackCardLast4 ? "Replace test card" : "Authorize test card (₦100)"}
            </Link>
          </div>
        </Section>

        <Section title="Telegram" action={telegramOk ? <Badge tone="paid">Configured</Badge> : <Badge>Not configured</Badge>}>
          <KV k="Owner chat" v={env.telegramOwnerChatId ? `…${env.telegramOwnerChatId.slice(-4)}` : "TELEGRAM_OWNER_CHAT_ID not set"} />
          <KV k="Other chats" v="Ignored and logged" mono={false} />
          <div className="row px-4 py-3">
            <ActionButton url="/api/telegram/test" label="Send test message" done="Sent" />
          </div>
        </Section>

        <Section title="Simulate decline (dev only)">
          <p className="row px-4 pt-3 text-[13px] text-muted">Forces declines for one bill to show the retry path: two retries a minute apart, then failed and flagged. Never touches a live key.</p>
          <SimulateDecline current={s.simulateDeclineBillId} />
        </Section>

        {env.inboxSource === "fixtures" && (
          <Section title="Fixture inbox">
            <p className="row px-4 pt-3 text-[13px] text-muted">Sends a fixture email through the same pipeline as Gmail. Same as pnpm demo:send &lt;case&gt;.</p>
            <FixtureSender fixtures={fixtures} />
          </Section>
        )}
      </div>
      <p className="num mt-6 text-[11px] text-muted">
        Default caps: {naira(2_500_000)} per bill, {naira(6_000_000)} monthly.
      </p>
    </>
  );
}
