"use client";

export default function DashError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <div className="card flex items-center justify-between gap-4 px-4 py-3">
      <p className="text-[13px] text-failed">Could not load this page: {error.message.slice(0, 160)}</p>
      <button className="btn" onClick={reset}>
        Retry
      </button>
    </div>
  );
}
