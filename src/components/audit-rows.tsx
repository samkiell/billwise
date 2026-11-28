"use client";

import { useState } from "react";

export type AuditRow = { id: number; at: string; type: string; actor: string; subject: string | null; text: string; tone: string; payload: unknown };

const TONE: Record<string, string> = {
  flagged: "border-l-2 border-l-flagged",
  failed: "border-l-2 border-l-failed",
  paid: "border-l-2 border-l-paid",
  live: "border-l-2 border-l-accent/60",
  neutral: "border-l-2 border-l-transparent",
};

export function AuditRows({ rows }: { rows: AuditRow[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div role="list">
      {rows.map((r) => (
        <div key={r.id} role="listitem" className={`row ${TONE[r.tone] ?? ""}`}>
          <button className="grid w-full grid-cols-[52px_130px_170px_1fr] items-baseline gap-3 px-4 py-2 text-left hover:bg-raised max-md:grid-cols-[1fr]" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
            <span className="num text-[11px] text-muted">#{r.id}</span>
            <time className="num text-[12px] text-muted">{r.at}</time>
            <span className="num truncate text-[12px] text-muted">
              {r.type} <span className="opacity-60">· {r.actor}</span>
            </span>
            <span className="text-[13px]">{r.text}</span>
          </button>
          {open === r.id && (
            <pre className="num mx-4 mb-3 max-h-[360px] overflow-auto rounded-[8px] border border-line bg-bg p-3 text-[11px] leading-relaxed text-muted">
              {JSON.stringify({ subject: r.subject, ...((r.payload as object) ?? {}) }, null, 2)}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}
