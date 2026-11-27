import type { Intent, Store } from "./store";

const referenceFor = (id: string) => "billwise-" + id.replaceAll("_", ".");

function matches(data: {reference?: string; amount?: number; currency?: string; domain?: string} | undefined, intent: Intent) {
  return data?.reference === referenceFor(intent.id) && data.amount === intent.amount
    && data.currency === "NGN" && data.domain === "test";
}

export async function verifyPayment(store: Store, intent: Intent) {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (store.paused() || intent.channel !== "gmail" || !key?.startsWith("sk_test_")) return;
  const response = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(referenceFor(intent.id)), {
    headers: {authorization: "Bearer " + key}, signal: AbortSignal.timeout(10000),
  }).catch(() => undefined);
  if (!response?.ok) return;
  const payload = await response.json().catch(() => null);
  if (!matches(payload?.data, intent)) return;
  if (payload.data.status === "success") store.reconcile(intent.id, "paid");
  if (["failed", "abandoned", "reversed"].includes(payload.data.status)) store.reconcile(intent.id, "failed");
}

export async function execute(store: Store, id: string) {
  const intent = store.claim(id);
  if (!intent) return;
  if (intent.channel === "fixture") {
    store.finish(id, "paid", "simulation_only");
    return;
  }

  const key = process.env.PAYSTACK_SECRET_KEY;
  const email = process.env.PAYSTACK_TEST_EMAIL;
  const authorization = process.env.PAYSTACK_AUTHORIZATION_CODE;
  if (!key?.startsWith("sk_test_") || !email || !authorization) {
    store.finish(id, "failed", "test_payment_not_configured");
    return;
  }
  if (store.paused()) {
    store.finish(id, "failed", "paused_before_dispatch");
    return;
  }

  const reference = referenceFor(id);
  try {
    const response = await fetch("https://api.paystack.co/transaction/charge_authorization", {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({ authorization_code: authorization, email, reference, amount: intent.amount, currency: "NGN", queue: false }),
      signal: AbortSignal.timeout(15000),
    });
    const payload = await response.json();
    if (response.ok && payload.data?.status === "success" && matches(payload.data, intent)) {
      store.finish(id, "paid", "paystack_test_confirmed");
      return;
    }
    store.finish(id, "review", "paystack_outcome_requires_verification");
  } catch {
    store.finish(id, "review", "paystack_outcome_unknown");
  }
}
