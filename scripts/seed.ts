import { closeDb, getDb } from "@/db/client";
import { seedDatabase } from "@/db/seed";

await seedDatabase(getDb());
console.log("Seeded: 4 bills (spotify, netflix, dstv, data), settings, heartbeat, 90 days of history.");
await closeDb();
