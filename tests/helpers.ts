import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { setDb, schema, type Db } from "@/db/client";
import { seedDatabase } from "@/db/seed";
import { setNotifier, RecorderNotifier } from "@/telegram/notifier";
import { setPaystack, type PaystackClient } from "@/payments/paystack";
import { setModelClient, type ModelClient } from "@/agent/model";

export type TestEnv = { db: Db; pg: PGlite; telegram: RecorderNotifier; close: () => Promise<void> };

/** A fresh in-memory Postgres with the real migrations (including the append-only trigger) and seed data. */
export async function setupTestDb(opts: { paystack?: PaystackClient; model?: ModelClient | null; seed?: boolean } = {}): Promise<TestEnv> {
  const pg = new PGlite();
  const db = drizzle(pg, { schema }) as unknown as Db;
  await migrate(drizzle(pg), { migrationsFolder: "./drizzle" });
  setDb(db);
  if (opts.seed !== false) await seedDatabase(db);
  const telegram = new RecorderNotifier();
  setNotifier(telegram);
  setModelClient(opts.model === undefined ? null : opts.model);
  setPaystack(opts.paystack);
  return {
    db,
    pg,
    telegram,
    close: async () => {
      setDb(undefined);
      setNotifier(undefined);
      setPaystack(undefined);
      setModelClient(undefined);
      await pg.close();
    },
  };
}
