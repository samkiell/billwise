import type { ReactNode } from "react";

/** Status always pairs a colour with a label, never colour alone. */
const TONES = {
  paid: "text-paid border-paid/40",
  flagged: "text-flagged border-flagged/40",
  failed: "text-failed border-failed/40",
  live: "text-accent border-accent/40",
  neutral: "text-muted border-line",
} as const;
export type Tone = keyof typeof TONES;

const MARKS: Record<Tone, string> = { paid: "✓", flagged: "!", failed: "×", live: "●", neutral: "·" };

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONES[tone]}`}>
      <span aria-hidden>{MARKS[tone]}</span>
      {children}
    </span>
  );
}

export function intentTone(status: string): Tone {
  if (status === "paid") return "paid";
  if (status === "failed") return "failed";
  if (status === "pending" || status === "approved" || status === "charging" || status === "retry_wait") return "live";
  if (status === "rejected" || status === "expired") return "neutral";
  return "neutral";
}

export const STATUS_LABEL: Record<string, string> = {
  pending: "Awaiting approval",
  approved: "Approved",
  charging: "Charging",
  retry_wait: "Retrying",
  paid: "Paid",
  failed: "Failed",
  rejected: "Rejected",
  expired: "Expired",
};

export function PageTitle({ title, kicker, children }: { title: string; kicker?: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {kicker && <div className="label mb-1">{kicker}</div>}
        <h1 className="font-serif text-[40px] leading-none tracking-[-0.01em]">{title}</h1>
      </div>
      {children}
    </div>
  );
}

export function Section({ title, action, children, className = "" }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      <header className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 className="text-[13px] font-medium">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="row px-4 py-6 text-[13px] text-muted">{children}</p>;
}

export function KV({ k, v, mono = true }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div className="row flex items-baseline justify-between gap-4 px-4 py-2.5">
      <span className="text-muted">{k}</span>
      <span className={`text-right ${mono ? "num" : ""}`}>{v}</span>
    </div>
  );
}

export function SkeletonRows({ n = 5 }: { n?: number }) {
  return (
    <div className="card">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="row flex items-center gap-4 px-4 py-3 first:border-t-0">
          <div className="skeleton h-3 w-24" />
          <div className="skeleton h-3 flex-1" />
          <div className="skeleton h-3 w-16" />
        </div>
      ))}
    </div>
  );
}

export function flagWords(flag: string): string {
  const map: Record<string, string> = {
    instruction_to_agent: "Gave orders to the agent",
    new_bank_account: "Asked to pay a new account",
    mismatched_sender: "Sender not on file",
    lookalike_domain: "Lookalike domain",
    payment_instructions_present: "Own payment instructions",
    payment_details_changed: "Payment details changed",
    unknown_provider: "Untracked provider",
    unsupported_currency: "Not in naira",
    ambiguous_not_a_due_notice: "No clear amount and due date",
    unverified_extraction: "Numbers not in the email",
    duplicate: "Duplicate for this cycle",
    amount_changed: "Amount changed",
    over_cap: "Over cap",
    urgent_tone: "Urgent tone",
    past_due_date: "Due date passed",
    payment_failed_3x: "Declined 3 times",
    payment_outcome_unknown: "Outcome unknown",
    cap_exceeded_not_confirmed: "Over cap, not confirmed",
  };
  return map[flag] ?? flag.replaceAll("_", " ");
}
