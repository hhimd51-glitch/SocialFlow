import { defineConfig } from "drizzle-kit";

// `npm run db:generate` only diffs src/lib/db/schema.ts against the migration
// history in ./drizzle — it never connects to a database. Migrations are applied
// with `npm run db:migrate` (see scripts/migrate.ts).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  schemaFilter: ["app"],
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://localhost:5432/socialflow",
  },
});
