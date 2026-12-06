import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rowsOf, type Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { createTestDb, seedAccount, seedMedia, seedWorkspace } from "./helpers/db";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => close());

describe("database schema", () => {
  it("applies the migrations into the app schema", async () => {
    const tables = rowsOf<{ table_name: string }>(
      await db.execute(sql`select table_name from information_schema.tables where table_schema = 'app' order by 1`),
    ).map((r) => r.table_name);
    expect(tables).toContain("post_targets");
    expect(tables).toContain("social_account_secrets");
    expect(tables.length).toBe(18);
  });

  it("keeps nothing in the public schema", async () => {
    const tables = rowsOf(
      await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public'`),
    );
    expect(tables).toEqual([]);
  });

  it("removes a workspace's data with the workspace", async () => {
    const { workspaceId } = await seedWorkspace(db);
    const account = await seedAccount(db, workspaceId, "tiktok");
    const media = await seedMedia(db, workspaceId);
    const [post] = await db.insert(schema.posts).values({ workspaceId, caption: "hello" }).returning();
    await db.insert(schema.postMedia).values({ postId: post.id, mediaId: media.id, position: 0 });
    await db.insert(schema.postTargets).values({ postId: post.id, workspaceId, accountId: account.id });

    await db.delete(schema.posts).where(sql`${schema.posts.id} = ${post.id}`);
    await db.delete(schema.workspaces).where(sql`${schema.workspaces.id} = ${workspaceId}`);

    expect(await db.select().from(schema.socialAccounts)).toEqual([]);
    expect(await db.select().from(schema.mediaAssets)).toEqual([]);
    expect(await db.select().from(schema.postTargets)).toEqual([]);
  });

  it("refuses the same imported file twice in one workspace", async () => {
    const { workspaceId } = await seedWorkspace(db);
    await seedMedia(db, workspaceId, { source: "drive", sourceRef: "file-1" });
    await expect(seedMedia(db, workspaceId, { source: "drive", sourceRef: "file-1" })).rejects.toThrow();
    // Uploads have no source ref and are never deduplicated.
    await seedMedia(db, workspaceId);
    await seedMedia(db, workspaceId);
  });
});
