/**
 * pnpm demo:reset --yes
 * Clears payment intents, non-seed bill events and jobs, resets bills to seed values, and
 * unpauses. The audit trail is append-only and is kept; a demo.reset event marks the reset.
 * Keeps settings such as caps, the Gmail connection and the Paystack test card.
 */
import { closeDb } from "@/db/client";
import { resetDemo } from "@/lib/demo-reset";

if (!process.argv.includes("--yes")) {
  console.log("This deletes all payment intents, non-seed bill events and jobs. Run: pnpm demo:reset --yes");
  process.exit(1);
}
try {
  const r = await resetDemo();
  console.log(`Reset: ${r.intents} intents, ${r.billEvents} bill events, ${r.jobs} jobs removed. Bills back to seed values. Audit trail kept.`);
} finally {
  await closeDb();
}
