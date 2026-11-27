import { fixtures } from "../lib/fixtures";
import { Store } from "../lib/store";
const store = new Store(":memory:");
let failed = 0;
for (const sample of fixtures()) {
  const result = store.ingest(sample.mail, sample.facts, "fixture");
  const expected = sample.expected;
  const pass = (expected === "intent" ? result.outcome === "intent" : result.reason === expected)
    && store.snapshot().intents.every(intent => intent.state === "pending");
  if (!pass) failed++;
  console.log(JSON.stringify({id:sample.mail.id, expected, actual: result.reason, pass}));
}
console.log(`${fixtures().length - failed}/${fixtures().length} local cases passed. No gateway calls.`);
process.exitCode = failed ? 1 : 0;
store.db.close();
