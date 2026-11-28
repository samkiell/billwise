import Link from "next/link";
import { overview } from "@/web/queries";
import { naira, shortDate, daysBetween, timeWAT } from "@/lib/format";
import { billLabel } from "@/telegram/messages";
import { AutoRefresh, IntentActions } from "@/components/client";
import { Badge, Empty, PageTitle, Section, flagWords } from "@/components/ui";
import { describeEvent } from "@/components/audit-line";

export const dynamic = "force-dynamic";
export const metadata = { title: "Overview" };

export default async function OverviewPage() {
  const o = await overview();
  const pct = Math.min(100, Math.round((o.spentKobo / Math.max(1, o.monthlyCapKobo)) * 100));
  return (
    <>
      <AutoRefresh ms={4000} />
      <PageTitle title="Overview" kicker="This month" />

      <div className="mb-4 grid gap-4 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="card p-5">
          <div className="label">Spent vs monthly cap</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-serif text-[44px] leading-none">{naira(o.spentKobo)}</span>
            <span className="num text-muted">of {naira(o.monthlyCapKobo)}</span>
          </div>
          <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-raised" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Month spend">
            <div className={`h-full ${pct > 90 ? "bg-failed" : "bg-paid"}`} style={{ width: `${pct}%` }} />
          </div>
          <div className="num mt-2 text-[12px] text-muted">
            {pct}% used · per-bill cap {naira(o.perBillCapKobo)}
          </div>
        </div>
        <div className="card p-5">
          <div className="label">Pending approvals</div>
          <div className="mt-2 font-serif text-[44px] leading-none">{o.pending.length}</div>
          <Link href="/approvals" className="mt-3 inline-block text-[12px] text-muted hover:text-ink">
            Open approvals →
          </Link>
        </div>
        <div className="card p-5">
          <div className="label">Flagged, last 7 days</div>
          <div className={`mt-2 font-serif text-[44px] leading-none ${o.flaggedThisWeek ? "text-flagged" : ""}`}>{o.flaggedThisWeek}</div>
          <Link href="/audit?type=flag" className="mt-3 inline-block text-[12px] text-muted hover:text-ink">
            See flags →
          </Link>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          <Section title="Pending approvals">
            {o.pending.length === 0 ? (
              <Empty>Nothing waiting for you.</Empty>
            ) : (
              o.pending.map(({ intent, bill }) => (
                <div key={intent.id} className="row flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <div className="font-medium">{billLabel(bill)}</div>
                    <div className="num text-[12px] text-muted">
                      {naira(intent.amountKobo)} · due {shortDate(intent.dueDate)} · expires {timeWAT(intent.expiresAt)}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {intent.riskFlags.map((f) => (
                        <Badge key={f} tone={f === "over_cap" || f === "amount_changed" ? "flagged" : "neutral"}>
                          {flagWords(f)}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <IntentActions id={intent.id} overCap={intent.riskFlags.includes("over_cap")} disabled={o.paused} />
                </div>
              ))
            )}
          </Section>

          <Section title="Latest activity" action={<Link href="/audit" className="text-[12px] text-muted hover:text-ink">Full audit log →</Link>}>
            {o.latest.length === 0 ? (
              <Empty>No activity yet. Send a fixture from Settings, or run pnpm demo:send spotify-renewal-same.</Empty>
            ) : (
              o.latest.map((e) => {
                const d = describeEvent(e);
                return (
                  <div key={e.id} className={`row flex items-baseline gap-3 px-4 py-2 ${d.tone === "flagged" ? "border-l-2 border-l-flagged" : ""}`}>
                    <time className="num w-[120px] shrink-0 text-[12px] text-muted">{timeWAT(e.createdAt)}</time>
                    <span className="num w-[150px] shrink-0 truncate text-[12px] text-muted">{e.type}</span>
                    <span className="min-w-0 text-[13px]">{d.text}</span>
                  </div>
                );
              })
            )}
          </Section>
        </div>

        <Section title="Next due" action={<Link href="/bills" className="text-[12px] text-muted hover:text-ink">All bills →</Link>}>
          {o.nextDue.length === 0 ? (
            <Empty>No bills due this week.</Empty>
          ) : (
            o.nextDue.map((b) => {
              const days = b.nextDue ? daysBetween(o.today, b.nextDue) : null;
              return (
                <div key={b.id} className="row flex items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <div className="font-medium">{billLabel(b)}</div>
                    <div className="num text-[12px] text-muted">{shortDate(b.nextDue)}{days !== null ? ` · ${days < 0 ? `${-days}d overdue` : days === 0 ? "today" : `in ${days}d`}` : ""}</div>
                  </div>
                  <div className="num text-[15px]">{naira(b.expectedAmountKobo)}</div>
                </div>
              );
            })
          )}
        </Section>
      </div>
    </>
  );
}
