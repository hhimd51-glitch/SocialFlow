import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decryptJson } from "@/lib/crypto";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { DriveClient, DriveFile } from "@/lib/drive/client";
import { setProviderForTesting } from "@/lib/providers";
import { ProviderError, type Provider, type TokenSet } from "@/lib/providers/types";
import { disconnectAccount, getFreshTokens, saveConnectedAccount } from "@/lib/services/accounts";
import { deleteMedia } from "@/lib/services/media";
import { getPost, listPosts, savePost } from "@/lib/services/posts";
import { addSlots } from "@/lib/services/queue";
import { setDriveClientFactoryForTesting, syncSource } from "@/lib/services/sources";
import { instantFromLocal, toDateTimeLocalValue } from "@/lib/time";
import { runTick } from "@/lib/worker/tick";
import { syncAccountInbox, syncAccountMetrics } from "@/lib/worker/sync";
import { createTestDb, seedAccount, seedMedia, seedWorkspace } from "./helpers/db";
import { createTestStorage, patternBytes } from "./helpers/storage";

const TZ = "Asia/Almaty";
const MB = 1024 * 1024;

let db: Db;
let closeDb: () => Promise<void>;
let storage: Awaited<ReturnType<typeof createTestStorage>>;

beforeAll(async () => {
  ({ db, close: closeDb } = await createTestDb());
  storage = await createTestStorage();
});
afterAll(async () => {
  setDriveClientFactoryForTesting(undefined);
  setProviderForTesting("tiktok", undefined);
  await storage.close();
  await closeDb();
});

function fakeDrive(files: DriveFile[], contents: Record<string, Uint8Array> = {}): DriveClient & { downloads: string[] } {
  const downloads: string[] = [];
  return {
    downloads,
    accountEmail: async () => "me@example.com",
    folder: async (id) => ({ id, name: "TikTok videos" }),
    listMedia: async () => files,
    download: async (fileId) => {
      downloads.push(fileId);
      const bytes = contents[fileId] ?? patternBytes(2048);
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
    },
  };
}

const driveFile = (id: string, name: string, minutesAgo: number, extra: Partial<DriveFile> = {}): DriveFile => ({
  id,
  name,
  mimeType: "video/mp4",
  sizeBytes: 2048,
  createdTime: new Date(Date.now() - minutesAgo * 60_000),
  durationMs: 15_000,
  width: 1080,
  height: 1920,
  ...extra,
});

describe("Google Drive import", () => {
  it("copies new files, queues them into free slots and never imports a file twice", async () => {
    const ws = await seedWorkspace(db, { timezone: TZ });
    const telegram = await seedAccount(db, ws.workspaceId, "telegram");
    for (const minuteOfDay of [9 * 60, 13 * 60 + 30, 19 * 60]) {
      await addSlots(db, ws.workspaceId, { weekdays: [1, 2, 3, 4, 5, 6, 7], minuteOfDay });
    }
    const [source] = await db
      .insert(schema.contentSources)
      .values({
        workspaceId: ws.workspaceId,
        kind: "google_drive",
        accountLabel: "me@example.com",
        config: { folderId: "folder-1", folderName: "TikTok videos", accountIds: [telegram.id], mode: "queue", captionTemplate: "{name} #daily" },
        createdBy: ws.userId,
      })
      .returning();

    const files = [
      driveFile("f1", "Утро.mp4", 30),
      driveFile("f2", "День.mp4", 20),
      driveFile("f3", "notes.pdf", 10, { mimeType: "application/pdf" }),
      driveFile("f4", "Вечер.mp4", 5),
    ];
    const drive = fakeDrive(files, { f1: patternBytes(5000) });
    setDriveClientFactoryForTesting(async () => drive);

    const now = instantFromLocal(TZ, 2026, 12, 7, 11 * 60);
    const report = await syncSource(db, source, { deadline: Date.now() + 30_000, now });
    expect(report).toEqual({ imported: 3, scheduled: 3, skipped: 1, remaining: 0 });
    expect(drive.downloads).toEqual(["f1", "f2", "f4"]);

    const posts = await listPosts(db, ws.workspaceId, { order: "schedule" });
    expect(posts.map((p) => [p.caption, p.origin, toDateTimeLocalValue(p.scheduledAt!, TZ)])).toEqual([
      ["Утро #daily", "drive", "2026-12-07T13:30"],
      ["День #daily", "drive", "2026-12-07T19:00"],
      ["Вечер #daily", "drive", "2026-12-08T09:00"],
    ]);

    // The bytes really are in storage, under the imported media row.
    const [media] = await db
      .select()
      .from(schema.mediaAssets)
      .where(and(eq(schema.mediaAssets.workspaceId, ws.workspaceId), eq(schema.mediaAssets.sourceRef, "f1")));
    // Drive's listing said 2048 bytes; what counts is what was actually stored.
    expect(media).toMatchObject({ status: "ready", source: "drive", originalName: "Утро.mp4", sizeBytes: 5000 });
    expect((await storage.storage.stat(media.storageKey))?.sizeBytes).toBe(5000);
    expect(Array.from(await storage.storage.readRange(media.storageKey, 250, 253))).toEqual([250, 0, 1, 2]);

    // A second run finds nothing new.
    const again = await syncSource(db, source, { deadline: Date.now() + 30_000, now });
    expect(again).toMatchObject({ imported: 0, scheduled: 0 });
    expect(drive.downloads).toHaveLength(3);

    const [after] = await db.select().from(schema.contentSources).where(eq(schema.contentSources.id, source.id));
    expect(after.importedCount).toBe(3);
    expect(after.lastSyncedAt).not.toBeNull();
  });

  it("keeps what it cannot schedule as a draft, and leaves a failed download for the next run", async () => {
    const ws = await seedWorkspace(db, { timezone: TZ });
    const tiktok = await seedAccount(db, ws.workspaceId, "tiktok");
    await addSlots(db, ws.workspaceId, { weekdays: [1, 2, 3, 4, 5, 6, 7], minuteOfDay: 600 });
    const [source] = await db
      .insert(schema.contentSources)
      .values({
        workspaceId: ws.workspaceId,
        kind: "google_drive",
        accountLabel: "me@example.com",
        // No TikTok visibility was configured for the import, so posts cannot be scheduled yet.
        config: { folderId: "folder-2", folderName: "x", accountIds: [tiktok.id], mode: "queue", captionTemplate: "{name}" },
      })
      .returning();

    setDriveClientFactoryForTesting(async () => fakeDrive([driveFile("d1", "clip.mp4", 5)]));
    const report = await syncSource(db, source, { deadline: Date.now() + 30_000 });
    expect(report).toMatchObject({ imported: 1, scheduled: 0 });
    const [draft] = await listPosts(db, ws.workspaceId, { order: "recent" });
    expect(draft).toMatchObject({ status: "draft", caption: "clip" });
    expect(draft.targets[0]).toMatchObject({ provider: "tiktok", status: "draft" });

    const broken = fakeDrive([driveFile("d2", "later.mp4", 1)]);
    broken.download = async () => {
      throw new ProviderError("network_error", "down", { retryable: true });
    };
    setDriveClientFactoryForTesting(async () => broken);
    await expect(syncSource(db, source, { deadline: Date.now() + 30_000 })).rejects.toThrow("down");
    // The reservation was released: no half-imported row blocks the retry.
    const leftovers = await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.sourceRef, "d2"));
    expect(leftovers).toEqual([]);
  });
});

describe("account tokens", () => {
  function scriptedTikTok(refresh: Provider["refresh"]): Provider {
    return {
      id: "tiktok",
      capabilities: { accountMetrics: false, postMetrics: false, comments: "none", messages: "none" },
      connect: { kind: "token", connect: async () => { throw new Error("unused"); } },
      refresh,
      publish: async () => ({ status: "published", externalId: "x" }),
    };
  }

  it("stores tokens encrypted and refreshes them when they are about to expire", async () => {
    const ws = await seedWorkspace(db);
    const initial: TokenSet = { accessToken: "a1", refreshToken: "r1", accessExpiresAt: Date.now() + 60_000 };
    const account = await saveConnectedAccount(db, {
      workspaceId: ws.workspaceId,
      userId: ws.userId,
      provider: "tiktok",
      connected: { tokens: initial, profile: { externalId: "open-1", username: "creator", displayName: "Creator", scopes: ["video.publish"], meta: {} } },
    });

    const [stored] = await db.select().from(schema.socialAccountSecrets).where(eq(schema.socialAccountSecrets.accountId, account.id));
    expect(stored.payload).not.toContain("a1");
    expect(decryptJson<TokenSet>(stored.payload).refreshToken).toBe("r1");

    let refreshes = 0;
    setProviderForTesting(
      "tiktok",
      scriptedTikTok(async (tokens) => {
        if ((tokens.accessExpiresAt ?? 0) - Date.now() > 600_000) return null;
        refreshes++;
        return { accessToken: "a2", refreshToken: "r2", accessExpiresAt: Date.now() + 86_400_000 };
      }),
    );

    expect((await getFreshTokens(db, account)).accessToken).toBe("a2");
    // The rotated refresh token was saved, and the fresh token is reused from now on.
    expect((await getFreshTokens(db, account)).refreshToken).toBe("r2");
    expect(refreshes).toBe(1);
  });

  it("flags the account when the grant is gone, and reconnecting clears the flag", async () => {
    const ws = await seedWorkspace(db);
    const connected = {
      tokens: { accessToken: "a", refreshToken: "r", accessExpiresAt: 0 },
      profile: { externalId: "open-2", username: "c2", displayName: "C2", scopes: [], meta: { note: "kept" } },
    };
    const account = await saveConnectedAccount(db, { workspaceId: ws.workspaceId, userId: ws.userId, provider: "tiktok", connected });

    setProviderForTesting(
      "tiktok",
      scriptedTikTok(async () => {
        throw new ProviderError("tiktok_invalid_grant", "Reconnect the account.", { reauth: true });
      }),
    );
    await expect(getFreshTokens(db, account)).rejects.toMatchObject({ reauth: true });
    const [flagged] = await db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, account.id));
    expect(flagged).toMatchObject({ status: "needs_reauth", lastError: "Reconnect the account." });

    const again = await saveConnectedAccount(db, {
      workspaceId: ws.workspaceId,
      userId: ws.userId,
      provider: "tiktok",
      connected: { ...connected, profile: { ...connected.profile, displayName: "C2 renamed", meta: { extra: 1 } } },
    });
    // Same row, so the account's posts and history stay attached.
    expect(again.id).toBe(account.id);
    expect(again).toMatchObject({ status: "active", lastError: null, displayName: "C2 renamed", meta: { note: "kept", extra: 1 } });
  });

  it("disconnecting drops the tokens and cancels what was waiting, but keeps history", async () => {
    const ws = await seedWorkspace(db, { timezone: TZ });
    const telegram = await seedAccount(db, ws.workspaceId, "telegram");
    const media = await seedMedia(db, ws.workspaceId);
    const ctx = { workspaceId: ws.workspaceId, userId: ws.userId, timezone: TZ };
    const scheduled = await savePost(db, ctx, {
      caption: "later",
      mediaIds: [media.id],
      targets: [{ accountId: telegram.id, options: {} }],
      schedule: { mode: "at", at: new Date(Date.now() + 3_600_000) },
    });
    if (!scheduled.ok) throw new Error("expected ok");

    expect(await disconnectAccount(db, ws.workspaceId, telegram.id)).toBe(true);
    const post = await getPost(db, ws.workspaceId, scheduled.postId);
    expect(post?.status).toBe("canceled");
    expect(post?.targets[0].accountName).toBe("telegram test");

    // A disconnected account takes no new posts.
    const blocked = await savePost(db, ctx, { caption: "no", mediaIds: [], targets: [{ accountId: telegram.id, options: {} }], schedule: { mode: "now" } });
    expect(blocked).toMatchObject({ ok: false, error: "account_unavailable" });

    // Media attached to a post cannot be deleted from under it.
    expect(await deleteMedia(db, ws.workspaceId, media.id)).toBe("in_use");
  });
});

describe("metrics and inbox", () => {
  it("records account numbers, post numbers and comments for a published post", async () => {
    const ws = await seedWorkspace(db, { timezone: TZ });
    const youtube = await seedAccount(db, ws.workspaceId, "youtube");
    const media = await seedMedia(db, ws.workspaceId, { sizeBytes: 3 * MB });
    await storage.storage.write(media.storageKey, patternBytes(1024), { contentType: "video/mp4" });

    const created = await savePost(
      db,
      { workspaceId: ws.workspaceId, userId: ws.userId, timezone: TZ },
      { caption: "Обзор недели", mediaIds: [media.id], targets: [{ accountId: youtube.id, options: { privacy: "public" } }], schedule: { mode: "now" } },
    );
    if (!created.ok) throw new Error("expected ok");
    await runTick(db, { budgetMs: 8_000, publishOnly: true });
    // Pretend it went out a day ago, so the sandbox has views and comments to report.
    await db
      .update(schema.postTargets)
      .set({ publishedAt: new Date(Date.now() - 86_400_000) })
      .where(eq(schema.postTargets.postId, created.postId));

    expect(await syncAccountMetrics(db, youtube)).toBe(true);
    const [daily] = await db.select().from(schema.accountMetricsDaily).where(eq(schema.accountMetricsDaily.accountId, youtube.id));
    expect(daily.followers).toBeGreaterThan(0);
    expect(daily.day).toBe(new Date().toISOString().slice(0, 10));

    const post = await getPost(db, ws.workspaceId, created.postId);
    expect(post?.targets[0].metrics?.views).toBeGreaterThan(0);

    // Running it again the same day updates the row instead of adding one.
    await syncAccountMetrics(db, youtube);
    expect(await db.select().from(schema.accountMetricsDaily).where(eq(schema.accountMetricsDaily.accountId, youtube.id))).toHaveLength(1);

    expect(await syncAccountInbox(db, youtube)).toBe(2);
    expect(await syncAccountInbox(db, youtube)).toBe(0);
    const items = await db.select().from(schema.inboxItems).where(eq(schema.inboxItems.accountId, youtube.id));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: "comment", direction: "in", status: "open", contextTitle: "Обзор недели", targetId: post!.targets[0].id });
  });
});
