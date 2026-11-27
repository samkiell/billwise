import type { Store } from "./store";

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

  const reference = "billwise-" + id.replaceAll("_", ".");
  try {
    const response = await fetch("https://api.paystack.co/transaction/charge_authorization", {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({ authorization_code: authorization, email, reference, amount: intent.amount, currency: "NGN", queue: false }),
      signal: AbortSignal.timeout(15000),
    });
    const payload = await response.json();
    if (response.ok && payload.data?.status === "success" && payload.data.reference === reference && payload.data.amount === intent.amount && payload.data.currency === "NGN" && payload.data.domain === "test") {
      store.finish(id, "paid", "paystack_test_confirmed");
      return;
    }
    store.finish(id, "review", "paystack_outcome_requires_verification");
  } catch {
    store.finish(id, "review", "paystack_outcome_unknown");
  }
}
