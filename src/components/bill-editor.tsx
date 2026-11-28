"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

type BillFields = { id: string; plan: string | null; expectedAmountKobo: number | null; capKobo: number | null; accountRef: string | null; nextDue: string | null };

export function BillEditor({ bill }: { bill: BillFields }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  const [f, setF] = useState({
    plan: bill.plan ?? "",
    amount: bill.expectedAmountKobo === null ? "" : String(bill.expectedAmountKobo / 100),
    cap: bill.capKobo === null ? "" : String(bill.capKobo / 100),
    accountRef: bill.accountRef ?? "",
    nextDue: bill.nextDue ?? "",
  });

  if (!open)
    return (
      <button className="btn btn-ghost" onClick={() => setOpen(true)}>
        Edit
      </button>
    );

  const save = () =>
    start(async () => {
      setError("");
      const res = await fetch(`/api/bills/${bill.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          plan: f.plan || null,
          expectedAmountNaira: f.amount === "" ? null : Number(f.amount),
          capNaira: f.cap === "" ? null : Math.round(Number(f.cap)),
          accountRef: f.accountRef || null,
          nextDue: f.nextDue || null,
        }),
      });
      if (!res.ok) return setError("Could not save. Check the values.");
      setOpen(false);
      router.refresh();
    });

  const field = (k: keyof typeof f, label: string, type = "text") => (
    <label className="block">
      <span className="label mb-1 block">{label}</span>
      <input className="input" type={type} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} inputMode={type === "number" ? "decimal" : undefined} />
    </label>
  );

  return (
    <div className="row mt-3 grid gap-3 pt-3 sm:grid-cols-5">
      {field("plan", "Plan")}
      {field("amount", "Expected ₦", "number")}
      {field("cap", "Cap ₦ (blank = default)", "number")}
      {field("accountRef", "Account ref")}
      {field("nextDue", "Next due", "date")}
      <div className="flex items-center gap-2 sm:col-span-5">
        <button className="btn btn-primary" disabled={busy} onClick={save}>
          Save
        </button>
        <button className="btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
        {error && <span className="text-[12px] text-failed">{error}</span>}
      </div>
    </div>
  );
}
