import Link from "next/link";
import { env } from "@/lib/env";
import { getSettings } from "@/lib/settings";
import { ActionButton } from "@/components/client";
import { KV, PageTitle, Section } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Test card" };

const MESSAGES: Record<string, string> = {
  saved: "Test card saved. Billwise can now charge it after you approve.",
  failed: "The authorization did not succeed or the card is not reusable.",
  error: "Something went wrong verifying the authorization.",
};

export default async function PaymentPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const s = await getSettings();
  const testKey = env.paystackSecret.startsWith("sk_test_");
  return (
    <>
      <PageTitle title="Test card" kicker="One-time ₦100 authorization in Paystack test mode" />
      {q.card && <p className={`card mb-4 px-4 py-3 text-[13px] ${q.card === "saved" ? "text-paid" : "text-failed"}`}>{MESSAGES[q.card] ?? q.card}</p>}
      <Section title="Authorization">
        <KV k="Saved card" v={s.paystackCardLast4 ? `****${s.paystackCardLast4}` : "none"} />
        <KV k="Owner email sent to Paystack" v={env.ownerEmail} />
        <div className="row px-4 py-4 text-[13px] text-muted">
          {testKey ? (
            <>
              <p className="mb-3">
                Pay ₦100 with a Paystack test card. The usual success card is 4084 0840 8408 4081, any future expiry, CVV 408 (check Paystack&apos;s test cards page). The callback verifies the
                transaction and saves the reusable authorization. Later charges use it with charge_authorization.
              </p>
              <ActionButton url="/api/paystack/authorize/start" label="Open Paystack test checkout" primary />
            </>
          ) : env.paystackSecret ? (
            <p className="text-failed">The configured key is not an sk_test_ key. Billwise refuses it.</p>
          ) : (
            <p>No PAYSTACK_SECRET_KEY set. In fixtures mode, charges are simulated and recorded as such in the audit log.</p>
          )}
        </div>
      </Section>
      <Link href="/settings" className="mt-4 inline-block text-[13px] text-muted hover:text-ink">
        ← Back to settings
      </Link>
    </>
  );
}
