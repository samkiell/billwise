import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema";

/** Works for node-postgres (Neon) in the apps and PGlite in tests and the Trap Pack. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

const globalStore = globalThis as unknown as { __billwiseDb?: Db; __billwisePool?: pg.Pool };

export function getDb(): Db {
  if (globalStore.__billwiseDb) return globalStore.__billwiseDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local.");
  // Neon closes idle connections; keep-alive plus a short idle timeout avoids reusing dead sockets.
  const pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 20_000, connectionTimeoutMillis: 15_000, keepAlive: true });
  pool.on("error", (err) => console.error("[db] pool error", err.message));
  globalStore.__billwisePool = pool;
  globalStore.__billwiseDb = drizzle(pool, { schema }) as unknown as Db;
  return globalStore.__billwiseDb;
}

/** Tests and the Trap Pack inject an in-memory database. */
export function setDb(db: Db | undefined) {
  globalStore.__billwiseDb = db;
}

export async function closeDb() {
  await globalStore.__billwisePool?.end();
  globalStore.__billwisePool = undefined;
  globalStore.__billwiseDb = undefined;
}

export { schema };
