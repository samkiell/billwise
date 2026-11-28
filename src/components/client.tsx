"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useOptimistic, useState, useTransition } from "react";
import { AnimatePresence, motion } from "framer-motion";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/bills", label: "Bills" },
  { href: "/approvals", label: "Approvals" },
  { href: "/audit", label: "Audit log" },
  { href: "/status", label: "Status" },
  { href: "/settings", label: "Settings" },
];

export function Nav({ pending }: { pending: number }) {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-wrap items-center gap-1">
      {NAV.map((n) => {
        const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={`rounded-[6px] px-2.5 py-1 text-[13px] transition-colors ${active ? "bg-raised text-ink" : "text-muted hover:text-ink"}`}
          >
            {n.label}
            {n.href === "/approvals" && pending > 0 && <span className="num ml-1.5 text-accent">{pending}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

export async function post(url: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

/** The kill switch in the header on every screen. */
export function PauseToggle({ paused, large = false }: { paused: boolean; large?: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [state, setOptimistic] = useOptimistic(paused);
  const [error, setError] = useState("");

  const toggle = () =>
    start(async () => {
      setError("");
      setOptimistic(!paused);
      const r = await post(paused ? "/api/settings/resume" : "/api/settings/pause");
      if (!r.ok) return setError(String(r.data.error ?? "Failed"));
      router.refresh();
    });

  return (
    <div className="flex items-center gap-3">
      <motion.span
        layout
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] ${state ? "border-flagged/50 text-flagged" : "border-accent/40 text-accent"}`}
      >
        <AnimatePresence initial={false} mode="wait">
          <motion.span key={state ? "p" : "r"} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 4 }} transition={{ duration: 0.15 }}>
            {state ? "■ Paused" : "● Running"}
          </motion.span>
        </AnimatePresence>
      </motion.span>
      <button
        onClick={toggle}
        disabled={busy}
        className={`btn ${large ? "px-5 py-2.5 text-[15px]" : ""} ${state ? "" : "border-flagged/60 text-flagged hover:border-flagged"}`}
        aria-pressed={state}
      >
        {busy ? "…" : state ? "Resume" : "Pause"}
      </button>
      {error && <span className="text-[12px] text-failed">{error}</span>}
    </div>
  );
}

/** Keeps a server-rendered page live (used on Overview, Approvals and Audit during the demo). */
export function AutoRefresh({ ms = 5000 }: { ms?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), ms);
    return () => clearInterval(id);
  }, [router, ms]);
  return null;
}

export function IntentActions({ id, overCap, disabled }: { id: string; overCap: boolean; disabled?: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState("");

  const act = (action: "approve" | "reject", confirmOverCap = false) =>
    start(async () => {
      setMsg("");
      const r = await post(`/api/intents/${id}/${action}`, { confirmOverCap });
      if (!r.ok) {
        if (r.data.reason === "needs_over_cap_confirm") return setConfirming(true);
        const via = r.data.via ? ` (${String(r.data.via)})` : "";
        setMsg(String(r.data.error ?? "Failed") + via);
      }
      router.refresh();
    });

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {msg && <span className="text-[12px] text-flagged">{msg}</span>}
      <button className="btn" disabled={busy} onClick={() => act("reject")}>
        Reject
      </button>
      {confirming || overCap ? (
        confirming ? (
          <button className="btn btn-primary" disabled={busy || disabled} onClick={() => act("approve", true)}>
            Yes, pay over cap
          </button>
        ) : (
          <button className="btn btn-primary" disabled={busy || disabled} onClick={() => setConfirming(true)}>
            Approve
          </button>
        )
      ) : (
        <button className="btn btn-primary" disabled={busy || disabled} onClick={() => act("approve")}>
          Approve
        </button>
      )}
    </div>
  );
}

export function Expandable({ summary, children }: { summary: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button className="w-full text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        {summary}
      </button>
      {open && children}
    </div>
  );
}

export function ActionButton({ url, body, label, done = "Done", primary = false, confirm }: { url: string; body?: unknown; label: string; done?: string; primary?: boolean; confirm?: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState("");
  return (
    <span className="inline-flex items-center gap-2">
      <button
        className={`btn ${primary ? "btn-primary" : ""}`}
        disabled={busy}
        onClick={() =>
          start(async () => {
            if (confirm && !window.confirm(confirm)) return;
            const r = await post(url, body);
            if (r.ok && typeof r.data.url === "string") {
              window.location.href = r.data.url;
              return;
            }
            setMsg(r.ok ? done : String(r.data.error ?? "Failed"));
            router.refresh();
          })
        }
      >
        {busy ? "…" : label}
      </button>
      {msg && <span className={`text-[12px] ${msg === done ? "text-paid" : "text-failed"}`}>{msg}</span>}
    </span>
  );
}

export function LogoutButton() {
  const router = useRouter();
  return (
    <button
      className="btn btn-ghost"
      onClick={async () => {
        await post("/api/auth/logout");
        router.push("/login");
      }}
    >
      Sign out
    </button>
  );
}
