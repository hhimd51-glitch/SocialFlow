import "server-only";

import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { env, isLocalMode } from "@/lib/env";
import * as schema from "./schema";

/**
 * One database type for both drivers. Production talks to Supabase Postgres
 * through postgres-js; local mode and the tests use PGlite, a real Postgres
 * compiled to WASM that runs inside the Node process.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
/** A transaction handle has the same query API as the database itself. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

export const MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle");

type Holder = { db?: Promise<Db> };
// Survive hot reloads in `next dev`: a second PGlite on the same directory would corrupt it.
const holder = globalThis as unknown as { __socialflowDb?: Holder };
holder.__socialflowDb ??= {};

async function connectPostgres(url: string): Promise<Db> {
  const { default: postgres } = await import("postgres");
  const { drizzle } = await import("drizzle-orm/postgres-js");
  // `prepare: false` is required by Supabase's transaction pooler (port 6543),
  // which is the right endpoint for short-lived serverless functions.
  const client = postgres(url, { prepare: false, max: 5, idle_timeout: 20 });
  return drizzle(client, { schema }) as unknown as Db;
}

async function connectPglite(dataDir: string): Promise<Db> {
  const fs = await import("node:fs/promises");
  await fs.mkdir(dataDir, { recursive: true });
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = new PGlite(dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return db as unknown as Db;
}

export function getDb(): Promise<Db> {
  const h = holder.__socialflowDb!;
  if (!h.db) {
    const url = env.databaseUrl;
    if (url) {
      h.db = connectPostgres(url);
    } else if (isLocalMode()) {
      h.db = connectPglite(path.resolve(env.localDataDir, "pglite"));
    } else {
      h.db = Promise.reject(
        new Error("DATABASE_URL is not set. Configure a database, or set LOCAL_MODE=1 to run with the embedded one."),
      );
    }
    // A failed connection should not poison every later request.
    h.db.catch(() => {
      h.db = undefined;
    });
  }
  return h.db;
}

/** Replace the database, e.g. with an in-memory PGlite in tests. */
export function setDbForTesting(db: Db | undefined): void {
  holder.__socialflowDb!.db = db ? Promise.resolve(db) : undefined;
}

/**
 * `db.execute()` returns an array with postgres-js and `{ rows }` with PGlite.
 * Normalise both to a plain array.
 */
export function rowsOf<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown }).rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

export { schema };
