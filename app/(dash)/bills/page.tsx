import { billsPage } from "@/web/queries";
import { naira, shortDate, timeWAT } from "@/lib/format";
import { billLabel } from "@/telegram/messages";
import { BillEditor } from "@/components/bill-editor";
import { Badge, PageTitle } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bills" };

const DAY = 86_400_000;

function HistoryStrip({ history, now }: { history: { at: Date; amountKobo: number | null; kind: string }[]; now: number }) {
  const end = now;
  const start = end - 90 * DAY;
  const w = 360;
  const h = 34;
  const max = Math.max(1, ...history.map((x) => x.amountKobo ?? 0));
  const color: Record<string, string> = { paid: "var(--color-paid)", flag: "var(--color-flagged)", history: "var(--color-muted)", notice: "var(--color-ink)" };
  return (
    <figure className="min-w-0">
      <svg viewBox={`0 0 ${w} ${h + 12}`} className="h-[46px] w-full max-w-[360px]" role="img" aria-label={`90 day history: ${history.length} events`}>
        <line x1="0" x2={w} y1={h} y2={h} stroke="var(--color-line)" />
        {[30, 60].map((d) => (
          <line key={d} x1={(d / 90) * w} x2={(d / 90) * w} y1={h - 4} y2={h} stroke="var(--color-line)" />
        ))}
        {history.map((x, i) => {
          const cx = ((x.at.getTime() - start) / (end - start)) * w;
          const barH = x.amountKobo ? Math.max(3, (x.amountKobo / max) * (h - 6)) : 3;
          return (
            <rect key={i} x={Math.max(0, Math.min(w - 4, cx - 2))} y={h - barH} width="4" height={barH} rx="1" fill={color[x.kind] ?? "var(--color-muted)"}>
              <title>{`${timeWAT(x.at)} ${x.kind}${x.amountKobo ? " " + naira(x.amountKobo) : ""}`}</title>
            </rect>
          );
        })}
        <text x="0" y={h + 11} fontSize="9" fill="var(--color-muted)" fontFamily="var(--font-mono)">
          90d ago
        </text>
        <text x={w} y={h + 11} fontSize="9" fill="var(--color-muted)" textAnchor="end" fontFamily="var(--font-mono)">
          today
        </text>
      </svg>
    </figure>
  );
}

export default async function BillsPage() {
  const { bills, perBillCapKobo, now } = await billsPage();
  return (
    <>
      <PageTitle title="Bills" kicker="Four tracked bills. Only you add or change them." />
      <div className="mb-3 flex flex-wrap gap-3 text-[12px] text-muted">
        <span><span className="text-paid">■</span> paid by Billwise</span>
        <span><span className="text-muted">■</span> history (receipts, backfill)</span>
        <span><span className="text-ink">■</span> notice</span>
        <span><span className="text-flagged">■</span> flagged</span>
      </div>
      <div className="space-y-3">
        {bills.map((b) => (
          <article key={b.id} className="card px-4 py-4">
            <div className="grid items-center gap-4 md:grid-cols-[1.2fr_0.8fr_0.8fr_0.9fr_1.6fr_auto]">
              <div>
                <div className="font-medium">{billLabel(b)}</div>
                <div className="num text-[12px] text-muted">{b.accountRef ?? "no account ref"} · {b.senders.join(", ")}</div>
              </div>
              <div>
                <div className="label">Expected</div>
                <div className="num">{naira(b.expectedAmountKobo)}</div>
              </div>
              <div>
                <div className="label">Next due</div>
                <div className="num">{shortDate(b.nextDue)}</div>
              </div>
              <div>
                <div className="label">Last paid</div>
                <div className="num">{b.lastPaidAt ? timeWAT(b.lastPaidAt) : "—"}</div>
                <div className="num text-[11px] text-muted">cap {naira(b.capKobo ?? perBillCapKobo)}</div>
              </div>
              <HistoryStrip history={b.history} now={now} />
              <div className="flex items-center gap-2">
                {!b.active && <Badge>Inactive</Badge>}
                <BillEditor bill={{ id: b.id, plan: b.plan, expectedAmountKobo: b.expectedAmountKobo, capKobo: b.capKobo, accountRef: b.accountRef, nextDue: b.nextDue }} />
              </div>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
