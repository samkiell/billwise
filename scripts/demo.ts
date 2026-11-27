import { setTimeout } from "node:timers/promises";
import { Store } from "../lib/store";
import { fixtures } from "../lib/fixtures";

if ((process.env.INBOX_SOURCE ?? "fixtures") !== "fixtures") throw new Error("Run the sample only in fixtures mode.");
const store = new Store();
try {
  const [renewal, ...suspicious] = fixtures();
  const prepared = store.ingest(renewal.mail, renewal.facts, "fixture");
  console.log("Renewal:", prepared.reason);
  await setTimeout(2500);
  for (const sample of suspicious.slice(0, -1)) {
    const decision = store.ingest(sample.mail, sample.facts, "fixture");
    console.log(sample.mail.id + ":", decision.reason);
  }
  console.log("Open the dashboard to review the queued approval and audit trail.");
} finally {
  store.db.close();
}
