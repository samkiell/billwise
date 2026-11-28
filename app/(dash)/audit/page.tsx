import Link from "next/link";
import { auditEvents } from "@/web/queries";
import { timeWAT } from "@/lib/format";
import { AutoRefresh } from "@/components/client";
import { Empty, PageTitle, Section } from "@/components/ui";
import { AuditRows } from "@/components/audit-rows";
import { describeEvent } from "@/components/audit-line";

export const dynamic = "force-dynamic";
export const metadata = { title: "Audit log" };

const GROUPS = ["email", "engine", "model", "agent", "intent", "approval", "payment", "flag", "telegram", "gmail", "run", "job", "bill", "worker", "settings"];

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const { rows } = await auditEvents({ type: q.type, bill: q.bill, subject: q.subject, limit: 300 });
  const items = rows.map((e) => {
    const d = describeEvent(e);
    return { id: e.id, at: timeWAT(e.createdAt), type: e.type, actor: e.actor, subject: e.subjectId, text: d.text, tone: d.tone, payload: e.payload };
  });
  const filtered = Boolean(q.type || q.bill || q.subject);
  return (
    <>
      <AutoRefresh ms={5000} />
      <PageTitle title="Audit log" kicker="Append-only. What Billwise saw, what it decided, why, and what it called.">
        <a href="/api/audit/export" className="btn">
          Export JSONL
        </a>
      </PageTitle>
      <form className="card mb-4 flex flex-wrap items-end gap-3 px-4 py-3" method="get">
        <label>
          <span className="label mb-1 block">Type</span>
          <select name="type" defaultValue={q.type ?? ""} className="input w-[180px]">
            <option value="">All types</option>
            {GROUPS.map((g) => (
              <option key={g} value={g}>
                {g}.*
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="label mb-1 block">Bill</span>
          <select name="bill" defaultValue={q.bill ?? ""} className="input w-[160px]">
            <option value="">All bills</option>
            {["spotify", "netflix", "dstv", "data"].map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        {q.subject && <input type="hidden" name="subject" value={q.subject} />}
        <button className="btn">Filter</button>
        {filtered && (
          <Link href="/audit" className="btn btn-ghost">
            Clear{q.subject ? ` (subject ${q.subject.slice(0, 8)}…)` : ""}
          </Link>
        )}
      </form>
      <Section title={`${items.length} event${items.length === 1 ? "" : "s"}${items.length === 300 ? " (latest 300; export for all)" : ""}`}>
        {items.length === 0 ? <Empty>No events match.</Empty> : <AuditRows rows={items} />}
      </Section>
    </>
  );
}
