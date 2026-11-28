"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next") ?? "/";
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
    setBusy(false);
    if (!res.ok) return setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Sign in failed.");
    router.push(next.startsWith("/") && !next.startsWith("//") ? next : "/");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="card w-full max-w-sm p-6">
      <div className="mb-6">
        <div className="font-serif text-[34px] leading-none">Billwise</div>
        <p className="mt-2 text-muted">Owner sign in.</p>
      </div>
      <label className="label mb-1.5 block" htmlFor="password">
        Password
      </label>
      <input id="password" type="password" autoComplete="current-password" required autoFocus className="input mb-4" value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && (
        <p role="alert" className="mb-3 text-[13px] text-failed">
          {error}
        </p>
      )}
      <button className="btn btn-primary w-full" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <Suspense>
        <LoginForm />
      </Suspense>
    </main>
  );
}
