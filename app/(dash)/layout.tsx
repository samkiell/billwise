import Link from "next/link";
import { eq, count } from "drizzle-orm";
import { getDb } from "@/db/client";
import { paymentIntents } from "@/db/schema";
import { env } from "@/lib/env";
import { getSettings } from "@/lib/settings";
import { LogoutButton, Nav, PauseToggle } from "@/components/client";

export const dynamic = "force-dynamic";

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const db = getDb();
  const [s, [pending]] = await Promise.all([
    getSettings(db),
    db.select({ n: count() }).from(paymentIntents).where(eq(paymentIntents.status, "pending")),
  ]);
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-line bg-bg/95 backdrop-blur-none">
        <div className="mx-auto flex max-w-[1180px] flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="flex flex-wrap items-center gap-5">
            <Link href="/" className="font-serif text-[24px] leading-none">
              Billwise
            </Link>
            <Nav pending={Number(pending?.n ?? 0)} />
          </div>
          <div className="flex items-center gap-2">
            <span className="label hidden sm:inline">{env.inboxSource === "fixtures" ? "Fixtures mode" : "Gmail"}</span>
            <PauseToggle paused={s.agentPaused} />
            <LogoutButton />
          </div>
        </div>
      </header>
      {s.agentPaused && (
        <div role="status" className="border-b border-flagged/40 bg-flagged/10 px-5 py-2 text-center text-[13px] text-flagged">
          Billwise is paused. Nothing will run.
        </div>
      )}
      <main className="mx-auto max-w-[1180px] px-5 py-8">{children}</main>
    </div>
  );
}
