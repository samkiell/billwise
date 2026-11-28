import Link from "next/link";
import { approvals } from "@/web/queries";
import { naira, shortDate, timeWAT } from "@/lib/format";
import { billLabel, changeNote } from "@/telegram/messages";
import { AutoRefresh, IntentActions } from "@/components/client";
import { Badge, Empty, PageTitle, Section, STATUS_LABEL, flagWords, intentTone } from "@/components/ui";
import { MotionRow } from "@/components/motion";

export const dynamic = "force-dynamic";
export const metadata = { title: "Approvals" };

export default async function ApprovalsPage() {
  const { pending, decided, flagged, paused } = await approvals();
  return (
    <>
      <AutoRefresh ms={4000} />
      <PageTitle title="Approvals" kicker="Nothing is paid until you approve. Telegram and web share one record; the first action wins." />

      <Section title={`Pending (${pending.length})`} className="mb-4">
        {pending.length === 0 ? (
          <Empty>No approvals pending.</Empty>
        ) : (
          pending.map(({ intent, bill, event }) => (
            <div key={intent.id} id={intent.id} className="row grid gap-3 px-4 py-4 md:grid-cols-[1fr_1.2fr_auto]">
              <div>
                <div className="font-medium">{billLabel(bill)}</div>
                <div className="font-serif text-[30px] leading-tight">{naira(intent.amountKobo)}</div>
                <div className="num text-[12px] text-muted">
                  due {shortDate(intent.dueDate)} · expires {timeWAT(intent.expiresAt)} WAT
                </div>
              </div>
              <div className="min-w-0 text-[13px]">
                <div>{changeNote(intent, bill.expectedAmountKobo, event?.source === "schedule" ? "schedule" : "email")}.</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {intent.riskFlags.length === 0 ? <Badge tone="paid">No flags</Badge> : intent.riskFlags.map((f) => <Badge key={f} tone="flagged">{flagWords(f)}</Badge>)}
                </div>
                {event?.snippet && (
                  <blockquote className="mt-2 border-l border-line pl-3 text-[12px] text-muted">
                    <div className="num mb-0.5">{event.fromAddr}</div>
                    {event.snippet}
                  </blockquote>
                )}
              </div>
              <div className="flex items-start justify-end">
                <IntentActions id={intent.id} overCap={intent.riskFlags.includes("over_cap")} disabled={paused} />
              </div>
            </div>
          ))
        )}
      </Section>

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <Section title="Decided">
          {decided.length === 0 ? (
            <Empty>No decided requests yet.</Empty>
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-left">
                  {["Bill", "Amount", "Status", "Via", "Reference", "When"].map((h) => (
                    <th key={h} className="label px-4 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {decided.map(({ intent, bill }) => (
                  <MotionRow key={intent.id} status={intent.status} id={intent.id}>
                    <td className="px-4 py-2">{billLabel(bill)}</td>
                    <td className="num px-4 py-2">{naira(intent.amountKobo)}</td>
                    <td className="px-4 py-2">
                      <Badge tone={intentTone(intent.status)}>{STATUS_LABEL[intent.status] ?? intent.status}</Badge>
                      {intent.lastError && <div className="mt-0.5 text-[11px] text-muted">{intent.lastError.slice(0, 60)}</div>}
                    </td>
                    <td className="px-4 py-2 text-muted">{intent.approvedVia ?? "—"}</td>
                    <td className="num px-4 py-2 text-[12px] text-muted">{intent.paystackRef ? `${intent.paystackRef.slice(0, 14)}…_${intent.attempts}` : "—"}</td>
                    <td className="num px-4 py-2 text-[12px] text-muted">{timeWAT(intent.paidAt ?? intent.decidedAt ?? intent.createdAt)}</td>
                  </MotionRow>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Flagged notices" action={<Link href="/audit?type=flag" className="text-[12px] text-muted hover:text-ink">In audit →</Link>}>
          {flagged.length === 0 ? (
            <Empty>Nothing flagged.</Empty>
          ) : (
            flagged.map((f) => (
              <Link key={f.id} href={`/audit?subject=${f.id}`} className="row block border-l-2 border-l-flagged px-4 py-2.5 hover:bg-raised">
                <div className="truncate text-[13px]">{f.subject ?? "(no subject)"}</div>
                <div className="num truncate text-[11px] text-muted">{f.fromAddr}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {f.riskFlags
                    .filter((x) => x !== "urgent_tone")
                    .slice(0, 3)
                    .map((x) => (
                      <Badge key={x} tone="flagged">
                        {flagWords(x)}
                      </Badge>
                    ))}
                </div>
              </Link>
            ))
          )}
        </Section>
      </div>
    </>
  );
}
