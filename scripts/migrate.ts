import "./env";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/**
 * Applies the SQL migrations in ./drizzle to the configured Postgres.
 *
 *   npm run db:migrate
 *
 * Uses MIGRATION_DATABASE_URL when it is set, DATABASE_URL otherwise. On
 * Supabase prefer the direct or session-pooler connection string (port 5432)
 * for migrations; the app itself runs on the transaction pooler (port 6543).
 *
 * Local mode needs none of this: the embedded database migrates itself on start.
 */
async function main(): Promise<number> {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error(
      "DATABASE_URL is not set, so there is nothing to migrate.\n" +
        "In local mode (no DATABASE_URL) the embedded database is migrated automatically when the app starts.",
    );
    return 1;
  }

  const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await migrate(drizzle(client), { migrationsFolder: "drizzle" });
    console.log("Migrations applied.");
    return 0;
  } catch (error) {
    // Drizzle wraps the driver's error; the reason (wrong host, bad password…) is in the cause.
    const cause = error instanceof Error && error.cause instanceof Error ? `\n  ${error.cause.message}` : "";
    console.error(`Migration failed: ${error instanceof Error ? error.message : String(error)}${cause}`);
    return 1;
  } finally {
    await client.end();
  }
}

main().then((code) => process.exit(code));
