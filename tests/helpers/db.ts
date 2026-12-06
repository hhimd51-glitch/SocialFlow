import { randomBytes, randomUUID } from "node:crypto";
import { setEncryptionKeyForTesting } from "@/lib/crypto";
import { MIGRATIONS_FOLDER, setDbForTesting, type Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { ProviderId, Role } from "@/lib/domain";

type Opened = { db: Db; close: () => Promise<void> };

/** The default: a fresh in-memory Postgres (PGlite) per test file. Needs nothing installed. */
async function openPglite(): Promise<Opened> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db: db as unknown as Db, close: () => client.close() };
}

/**
 * With TEST_DATABASE_URL set, the same tests run against a real Postgres
 * server through postgres-js — the driver and the options the deployed app
 * uses. Every test file gets a database of its own, dropped afterwards.
 */
async function openPostgres(serverUrl: string): Promise<Opened> {
  const { default: postgres } = await import("postgres");
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const { migrate } = await import("drizzle-orm/postgres-js/migrator");

  const name = `socialflow_test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(serverUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  // The same options as src/lib/db/index.ts.
  const client = postgres(url.toString(), { prepare: false, max: 5, onnotice: () => {} });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

  return {
    db: db as unknown as Db,
    close: async () => {
      await client.end();
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}

/**
 * A fresh Postgres with the real migrations applied, installed as the app's
 * database for the duration of a test file.
 */
export async function createTestDb(): Promise<Opened> {
  const serverUrl = process.env.TEST_DATABASE_URL?.trim();
  const opened = serverUrl ? await openPostgres(serverUrl) : await openPglite();
  setEncryptionKeyForTesting(randomBytes(32));
  setDbForTesting(opened.db);
  return {
    db: opened.db,
    close: async () => {
      setDbForTesting(undefined);
      await opened.close();
    },
  };
}

export async function seedWorkspace(
  db: Db,
  opts: { timezone?: string; role?: Role } = {},
): Promise<{ userId: string; workspaceId: string; slug: string }> {
  const userId = randomUUID();
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.test`, name: "Test User" });
  const slug = `ws-${userId.slice(0, 8)}`;
  const [ws] = await db
    .insert(schema.workspaces)
    .values({ name: "Test workspace", slug, timezone: opts.timezone ?? "UTC", createdBy: userId })
    .returning();
  await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId, role: opts.role ?? "owner" });
  return { userId, workspaceId: ws.id, slug };
}

export async function seedAccount(
  db: Db,
  workspaceId: string,
  provider: ProviderId,
  overrides: Partial<typeof schema.socialAccounts.$inferInsert> = {},
): Promise<schema.SocialAccount> {
  const [account] = await db
    .insert(schema.socialAccounts)
    .values({
      workspaceId,
      provider,
      externalId: randomUUID(),
      username: `${provider}_test`,
      displayName: `${provider} test`,
      sandbox: true,
      ...overrides,
    })
    .returning();
  return account;
}

export async function seedMedia(
  db: Db,
  workspaceId: string,
  overrides: Partial<typeof schema.mediaAssets.$inferInsert> = {},
): Promise<schema.MediaAsset> {
  const [media] = await db
    .insert(schema.mediaAssets)
    .values({
      workspaceId,
      kind: "video",
      status: "ready",
      storageKey: `${workspaceId}/${randomUUID()}.mp4`,
      mime: "video/mp4",
      sizeBytes: 3_000_000,
      durationMs: 21_000,
      width: 1080,
      height: 1920,
      originalName: "clip.mp4",
      ...overrides,
    })
    .returning();
  return media;
}
