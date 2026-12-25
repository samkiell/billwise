"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { post } from "./client";

async function patch(body: unknown) {
  const res = await fetch("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.ok;
}

export function CapsForm({ perBill, monthly }: { perBill: number; monthly: number }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [a, setA] = useState(String(perBill / 100));
  const [b, setB] = useState(String(monthly / 100));
  const [msg, setMsg] = useState("");
  return (
    <form
      className="flex flex-wrap items-end gap-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const ok = await patch({ perBillCapNaira: Math.round(Number(a)), monthlyCapNaira: Math.round(Number(b)) });
          setMsg(ok ? "Saved" : "Invalid values");
          router.refresh();
        });
      }}
    >
      <label>
        <span className="label mb-1 block">Per bill (₦)</span>
        <input className="input w-[140px]" inputMode="numeric" value={a} onChange={(e) => setA(e.target.value)} />
      </label>
      <label>
        <span className="label mb-1 block">Monthly (₦)</span>
        <input className="input w-[140px]" inputMode="numeric" value={b} onChange={(e) => setB(e.target.value)} />
      </label>
      <button className="btn" disabled={busy}>
        Save caps
      </button>
      {msg && <span className={`text-[12px] ${msg === "Saved" ? "text-paid" : "text-failed"}`}>{msg}</span>}
    </form>
  );
}

export function SimulateDecline({ current }: { current: string | null }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      <select
        className={`input w-[200px] ${current ? "border-failed text-failed" : ""}`}
        value={current ?? ""}
        disabled={busy}
        onChange={(e) =>
          start(async () => {
            await patch({ simulateDeclineBillId: e.target.value || null });
            router.refresh();
          })
        }
      >
        <option value="">Off</option>
        {["spotify", "netflix", "dstv", "data"].map((b) => (
          <option key={b} value={b}>
            Decline every {b} charge
          </option>
        ))}
      </select>
      {current && <span className="text-[12px] text-failed">On. Shown in red on the status page.</span>}
    </div>
  );
}

export function FixtureSender({ fixtures }: { fixtures: string[] }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [name, setName] = useState(fixtures.includes("spotify-renewal-same") ? "spotify-renewal-same" : (fixtures[0] ?? ""));
  const [msg, setMsg] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      <select className="input w-[280px]" value={name} onChange={(e) => setName(e.target.value)}>
        {fixtures.map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
      <button
        className="btn"
        disabled={busy || !name}
        onClick={() =>
          start(async () => {
            const r = await post("/api/demo/send", { fixture: name });
            setMsg(!r.ok ? String(r.data.error ?? "Failed") : r.data.paused ? "Queued, but the agent is paused. Resume it and the worker will pick this up." : r.data.queued ? "Queued. The worker picks it up within a second." : "Already queued (duplicate), not queued again.");
            router.refresh();
          })
        }
      >
        Send fixture email
      </button>
      {msg && <span className="text-[12px] text-muted">{msg}</span>}
    </div>
  );
}
