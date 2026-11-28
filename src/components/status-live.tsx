"use client";

import { useEffect, useState } from "react";

type Snapshot = {
  now: string;
  paused: boolean;
  pausedAt: string | null;
  inbox: string;
  gmailEmail: string | null;
  gmailConnected: boolean;
  watchExpiresAt: string | null;
  simulateDeclineBillId: string | null;
  cardLast4: string | null;
  heartbeat: {
    at: string;
    ageSeconds: number | null;
    lastPollAt: string | null;
    lastPushAt: string | null;
    queueDepth: number;
    integrations: Record<string, string>;
    lastError: string | null;
  } | null;
  queued: { id: number; kind: string; runAt: string; tries: number }[];
  deadJobs: number;
  lastJobError: { kind: string; lastError: string | null } | null;
  lastSkippedPaused: { at: string; payload: { readyJobs?: number } } | null;
};

function age(iso: string | null | undefined, now: number): string {
  if (!iso || new Date(iso).getTime() === 0) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function when(iso: string | null | undefined) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function healthTone(v: string) {
  if (/^ok|configured|test key|fixtures|simulated/i.test(v)) return "text-paid";
  if (/error|auth_error|not a test key/i.test(v)) return "text-failed";
  return "text-flagged";
}

export function StatusLive() {
  const [s, setS] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as Snapshot;
        if (alive) {
          setS(data);
          setError("");
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "failed");
      }
    };
    void load();
    const poll = setInterval(load, 5000);
    const clock = setInterval(() => setTick(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(clock);
    };
  }, []);

  if (!s)
    return error ? (
      <div className="card flex items-center justify-between px-4 py-3">
        <span className="text-[13px] text-failed">Status unavailable: {error}</span>
        <button className="btn" onClick={() => location.reload()}>
          Retry
        </button>
      </div>
    ) : (
      <div className="grid gap-4 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="card h-[120px] p-4">
            <div className="skeleton mb-3 h-3 w-24" />
            <div className="skeleton h-8 w-32" />
          </div>
        ))}
      </div>
    );

  const hbAge = s.heartbeat?.at && new Date(s.heartbeat.at).getTime() > 0 ? Math.round((tick - new Date(s.heartbeat.at).getTime()) / 1000) : null;
  const alive = hbAge !== null && hbAge < 90;
  const watchDays = s.watchExpiresAt ? (new Date(s.watchExpiresAt).getTime() - tick) / 86_400_000 : null;

  return (
    <div className="space-y-4">
      {error && <div className="text-[12px] text-flagged">Last refresh failed ({error}). Showing previous data.</div>}
      {s.simulateDeclineBillId && (
        <div className="card border-failed/60 px-4 py-2.5 text-[13px] text-failed">Simulate decline is ON for {s.simulateDeclineBillId}. Every charge for that bill will be declined.</div>
      )}
      <div className="grid gap-4 md:grid-cols-4">
        <div className="card p-4">
          <div className="label">Worker heartbeat</div>
          <div className="mt-2 flex items-center gap-2">
            <span className={`inline-block h-2.5 w-2.5 rounded-full ${alive ? "animate-pulse bg-accent" : "bg-failed"}`} aria-hidden />
            <span className="font-serif text-[30px] leading-none">{hbAge === null ? "never" : `${hbAge}s`}</span>
          </div>
          <div className="mt-1 text-[12px] text-muted">{alive ? "Alive (beats every 30s)" : "Worker is not running or stalled"}</div>
        </div>
        <div className="card p-4">
          <div className="label">Agent</div>
          <div className={`mt-2 font-serif text-[30px] leading-none ${s.paused ? "text-flagged" : ""}`}>{s.paused ? "Paused" : "Running"}</div>
          <div className="mt-1 text-[12px] text-muted">
            {s.paused
              ? s.lastSkippedPaused
                ? `Skipped ${s.lastSkippedPaused.payload.readyJobs ?? "?"} queued job(s) ${age(s.lastSkippedPaused.at, tick)}`
                : `Since ${when(s.pausedAt)}`
              : "Kill switch off"}
          </div>
        </div>
        <div className="card p-4">
          <div className="label">Queue depth</div>
          <div className="mt-2 font-serif text-[30px] leading-none">{s.heartbeat?.queueDepth ?? s.queued.length}</div>
          <div className="mt-1 text-[12px] text-muted">{s.deadJobs ? <span className="text-failed">{s.deadJobs} dead job(s)</span> : "No dead jobs"}</div>
        </div>
        <div className="card p-4">
          <div className="label">Inbox</div>
          <div className="mt-2 font-serif text-[30px] leading-none">{s.inbox === "gmail" ? "Gmail" : "Fixtures"}</div>
          <div className="mt-1 truncate text-[12px] text-muted">{s.inbox === "gmail" ? (s.gmailEmail ?? "not connected") : "INBOX_SOURCE=fixtures"}</div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card">
          <h2 className="px-4 py-3 text-[13px] font-medium">Inbox checks</h2>
          {[
            ["Last Gmail poll", s.heartbeat?.lastPollAt ? `${age(s.heartbeat.lastPollAt, tick)} · ${when(s.heartbeat.lastPollAt)}` : "never"],
            ["Last Pub/Sub push", s.heartbeat?.lastPushAt ? `${age(s.heartbeat.lastPushAt, tick)} · ${when(s.heartbeat.lastPushAt)}` : "never"],
            ["Gmail watch expires", s.watchExpiresAt ? `${when(s.watchExpiresAt)}${watchDays !== null && watchDays < 2 ? " (renewing)" : ""}` : "no watch"],
            ["Paystack card", s.cardLast4 ? `****${s.cardLast4}` : "not authorized"],
          ].map(([k, v]) => (
            <div key={k} className="row flex justify-between gap-4 px-4 py-2.5">
              <span className="text-muted">{k}</span>
              <span className="num text-right">{v}</span>
            </div>
          ))}
        </section>
        <section className="card">
          <h2 className="px-4 py-3 text-[13px] font-medium">Integrations</h2>
          {Object.entries(s.heartbeat?.integrations ?? {}).length === 0 && <p className="row px-4 py-3 text-muted">Worker has not reported yet.</p>}
          {Object.entries(s.heartbeat?.integrations ?? {}).map(([k, v]) => (
            <div key={k} className="row flex justify-between gap-4 px-4 py-2.5">
              <span className="capitalize text-muted">{k}</span>
              <span className={`num text-right ${healthTone(v)}`}>{v}</span>
            </div>
          ))}
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card">
          <h2 className="px-4 py-3 text-[13px] font-medium">Next queued jobs</h2>
          {s.queued.length === 0 ? (
            <p className="row px-4 py-3 text-muted">Queue is empty.</p>
          ) : (
            s.queued.map((j) => (
              <div key={j.id} className="row flex justify-between gap-4 px-4 py-2">
                <span className="num">
                  {j.kind} <span className="text-muted">#{j.id}</span>
                </span>
                <span className="num text-[12px] text-muted">
                  {new Date(j.runAt).getTime() > tick ? `in ${Math.round((new Date(j.runAt).getTime() - tick) / 1000)}s` : s.paused ? "held (paused)" : "ready"}
                  {j.tries ? ` · try ${j.tries + 1}` : ""}
                </span>
              </div>
            ))
          )}
        </section>
        <section className="card">
          <h2 className="px-4 py-3 text-[13px] font-medium">Last error</h2>
          <p className="row num px-4 py-3 text-[12px] text-muted">{s.heartbeat?.lastError ?? s.lastJobError?.lastError ?? "None"}</p>
        </section>
      </div>
      <p className="num text-[11px] text-muted">Refreshes every 5 seconds · {when(s.now)} WAT</p>
    </div>
  );
}
