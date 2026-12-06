import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { rowsOf, type Db, type DbOrTx } from "@/lib/db";
import {
  contentSourceSecrets,
  contentSources,
  mediaAssets,
  workspaces,
  type ContentSource,
  type DriveSourceConfig,
} from "@/lib/db/schema";
import { createDriveClient, type DriveClient, type DriveFile } from "@/lib/drive/client";
import { googleRefresh } from "@/lib/providers/google";
import { defaultOptions } from "@/lib/providers/rules";
import { ProviderError, type FetchLike, type TokenSet } from "@/lib/providers/types";
import { getStorage, mediaKey } from "@/lib/storage";
import { listUsableAccounts } from "./accounts";
import { ACCEPTED_MIMES, maxUploadBytes } from "./media";
import { savePost } from "./posts";

/* ───────────────────────────── managing sources ───────────────────────────── */

export async function listSources(db: DbOrTx, workspaceId: string): Promise<ContentSource[]> {
  return db
    .select()
    .from(contentSources)
    .where(eq(contentSources.workspaceId, workspaceId))
    .orderBy(asc(contentSources.createdAt));
}

export async function getSource(db: DbOrTx, workspaceId: string, sourceId: string): Promise<ContentSource | null> {
  const [source] = await db
    .select()
    .from(contentSources)
    .where(and(eq(contentSources.workspaceId, workspaceId), eq(contentSources.id, sourceId)));
  return source ?? null;
}

/** Stores a freshly authorised Google Drive connection. The folder is chosen in a second step. */
export async function createDriveSource(
  db: Db,
  input: { workspaceId: string; userId: string; tokens: TokenSet; accountLabel: string },
): Promise<ContentSource> {
  return db.transaction(async (tx) => {
    const [source] = await tx
      .insert(contentSources)
      .values({
        workspaceId: input.workspaceId,
        kind: "google_drive",
        accountLabel: input.accountLabel,
        config: { folderId: "", folderName: "", accountIds: [], mode: "queue", captionTemplate: "{name}" },
        // Nothing to sync until a folder is set.
        enabled: false,
        createdBy: input.userId,
      })
      .returning();
    await tx.insert(contentSourceSecrets).values({
      sourceId: source.id,
      payload: encryptJson(input.tokens),
      accessExpiresAt: input.tokens.accessExpiresAt ? new Date(input.tokens.accessExpiresAt) : null,
    });
    return source;
  });
}

export async function updateSource(
  db: DbOrTx,
  workspaceId: string,
  sourceId: string,
  patch: { config?: DriveSourceConfig; enabled?: boolean },
): Promise<void> {
  await db
    .update(contentSources)
    .set({
      ...(patch.config ? { config: patch.config } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      lastError: null,
    })
    .where(and(eq(contentSources.workspaceId, workspaceId), eq(contentSources.id, sourceId)));
}

/** Removes the connection. Files already imported stay in the media library. */
export async function deleteSource(db: DbOrTx, workspaceId: string, sourceId: string): Promise<void> {
  await db
    .delete(contentSources)
    .where(and(eq(contentSources.workspaceId, workspaceId), eq(contentSources.id, sourceId)));
}

async function sourceTokens(db: Db, source: ContentSource, fetchImpl: FetchLike): Promise<TokenSet> {
  return db.transaction(async (tx) => {
    const [row] = rowsOf<{ payload: string }>(
      await tx.execute(
        sql`select payload from ${contentSourceSecrets} where ${contentSourceSecrets.sourceId} = ${source.id} for update`,
      ),
    );
    if (!row) {
      throw new ProviderError("no_credentials", "Google Drive access is missing. Connect Drive again.", { reauth: true });
    }
    const tokens = decryptJson<TokenSet>(row.payload);
    const fresh = await googleRefresh(tokens, fetchImpl);
    if (!fresh) return tokens;
    await tx
      .update(contentSourceSecrets)
      .set({
        payload: encryptJson(fresh),
        accessExpiresAt: fresh.accessExpiresAt ? new Date(fresh.accessExpiresAt) : null,
        updatedAt: new Date(),
      })
      .where(eq(contentSourceSecrets.sourceId, source.id));
    return fresh;
  });
}

type DriveClientFactory = (db: Db, source: ContentSource, fetchImpl: FetchLike) => Promise<DriveClient>;

const defaultFactory: DriveClientFactory = async (db, source, fetchImpl) =>
  createDriveClient((await sourceTokens(db, source, fetchImpl)).accessToken, fetchImpl);

let driveClientFactory: DriveClientFactory = defaultFactory;

export function setDriveClientFactoryForTesting(factory: DriveClientFactory | undefined): void {
  driveClientFactory = factory ?? defaultFactory;
}

export async function driveClientFor(db: Db, source: ContentSource, fetchImpl: FetchLike = fetch): Promise<DriveClient> {
  return driveClientFactory(db, source, fetchImpl);
}

/* ──────────────────────────────── importing ──────────────────────────────── */

export type SyncReport = {
  /** Files copied into the media library in this run. */
  imported: number;
  /** Of those, how many went onto the schedule (the rest were saved as drafts). */
  scheduled: number;
  /** Files left out because their type or size is not supported. */
  skipped: number;
  /** New files that did not fit into this run and wait for the next one. */
  remaining: number;
};

export function captionFromTemplate(template: string, fileName: string): string {
  const name = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, "").trim();
  return (template.trim() || "{name}").replaceAll("{name}", name).trim();
}

/** Files per source per run: imports are copied inside the worker's time budget. */
const MAX_FILES_PER_RUN = 5;

/**
 * Copies files that are new in the Drive folder into the media library and
 * creates a post for each: on the queue when the source says so and the post
 * passes every network's checks, otherwise as a draft so nothing is lost.
 */
export async function syncSource(
  db: Db,
  source: ContentSource,
  opts: { deadline: number; fetch?: FetchLike; now?: Date; maxFiles?: number },
): Promise<SyncReport> {
  const report: SyncReport = { imported: 0, scheduled: 0, skipped: 0, remaining: 0 };
  const config = source.config;
  if (!config.folderId) return report;
  const fetchImpl = opts.fetch ?? fetch;

  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, source.workspaceId));
  if (!workspace) return report;

  const drive = await driveClientFor(db, source, fetchImpl);
  const files = await drive.listMedia(config.folderId);

  const known = files.length
    ? await db
        .select({ ref: mediaAssets.sourceRef })
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.workspaceId, source.workspaceId),
            eq(mediaAssets.source, "drive"),
            inArray(
              mediaAssets.sourceRef,
              files.map((f) => f.id),
            ),
          ),
        )
    : [];
  const seen = new Set(known.map((row) => row.ref));

  const fresh: DriveFile[] = [];
  for (const file of files) {
    if (seen.has(file.id)) continue;
    const supported = ACCEPTED_MIMES[file.mimeType.toLowerCase()] !== undefined;
    if (!supported || file.sizeBytes <= 0 || file.sizeBytes > maxUploadBytes()) report.skipped++;
    else fresh.push(file);
  }

  const accounts = new Map((await listUsableAccounts(db, source.workspaceId)).map((a) => [a.id, a]));
  const targetAccounts = config.accountIds
    .map((id) => accounts.get(id))
    .filter((a): a is NonNullable<typeof a> => a?.status === "active");

  const storage = getStorage();
  const batch = fresh.slice(0, opts.maxFiles ?? MAX_FILES_PER_RUN);
  let done = 0;

  for (const file of batch) {
    if (Date.now() >= opts.deadline) break;
    const mime = file.mimeType.toLowerCase();
    const kind = ACCEPTED_MIMES[mime];
    const mediaId = randomUUID();
    const key = mediaKey(source.workspaceId, mediaId, mime, file.name);

    // Reserve the file first: the unique (workspace, source, source_ref) index
    // makes a concurrent run skip it instead of importing it twice.
    const reserved = await db
      .insert(mediaAssets)
      .values({
        id: mediaId,
        workspaceId: source.workspaceId,
        kind,
        status: "uploading",
        storageKey: key,
        mime,
        sizeBytes: file.sizeBytes,
        durationMs: file.durationMs,
        width: file.width,
        height: file.height,
        originalName: file.name.slice(0, 200),
        source: "drive",
        sourceRef: file.id,
        createdBy: source.createdBy,
      })
      .onConflictDoNothing()
      .returning({ id: mediaAssets.id });
    if (reserved.length === 0) continue;

    try {
      await storage.write(key, await drive.download(file.id), { contentType: mime });
      // Trust what actually landed in storage over what Drive's listing said: uploads are planned from this number.
      const stored = await storage.stat(key);
      if (!stored || stored.sizeBytes === 0) throw new Error(`Drive file ${file.name} arrived empty.`);
      await db.update(mediaAssets).set({ status: "ready", sizeBytes: stored.sizeBytes }).where(eq(mediaAssets.id, mediaId));
    } catch (error) {
      // Free the reservation so the next run tries this file again.
      await db.delete(mediaAssets).where(eq(mediaAssets.id, mediaId));
      throw error;
    }
    done++;
    report.imported++;

    const ctx = { workspaceId: source.workspaceId, userId: source.createdBy, timezone: workspace.timezone };
    const post = {
      caption: captionFromTemplate(config.captionTemplate, file.name),
      mediaIds: [mediaId],
      origin: "drive" as const,
      targets: targetAccounts.map((account) => ({
        accountId: account.id,
        options: config.accountOptions?.[account.id] ?? defaultOptions(account.provider, [{ kind, mime, sizeBytes: file.sizeBytes }]),
      })),
    };

    let scheduled = false;
    if (config.mode === "queue" && post.targets.length > 0) {
      const result = await savePost(db, ctx, { ...post, schedule: { mode: "queue" } }, opts.now);
      scheduled = result.ok;
    }
    if (scheduled) report.scheduled++;
    else await savePost(db, ctx, { ...post, schedule: { mode: "draft" } }, opts.now);
  }

  report.remaining = fresh.length - done;
  await db
    .update(contentSources)
    .set({
      lastSyncedAt: new Date(),
      lastError: null,
      importedCount: sql`${contentSources.importedCount} + ${report.imported}`,
    })
    .where(eq(contentSources.id, source.id));
  return report;
}

export async function syncAllSources(db: Db, opts: { deadline: number; fetch?: FetchLike }): Promise<SyncReport> {
  const total: SyncReport = { imported: 0, scheduled: 0, skipped: 0, remaining: 0 };
  const sources = await db
    .select()
    .from(contentSources)
    .where(eq(contentSources.enabled, true))
    .orderBy(sql`${contentSources.lastSyncedAt} asc nulls first`);

  for (const source of sources) {
    if (Date.now() >= opts.deadline) break;
    try {
      const report = await syncSource(db, source, opts);
      total.imported += report.imported;
      total.scheduled += report.scheduled;
      total.skipped += report.skipped;
      total.remaining += report.remaining;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await db
        .update(contentSources)
        .set({
          lastError: message.slice(0, 500),
          lastSyncedAt: new Date(),
          // A revoked grant will not heal by itself; stop trying until Drive is reconnected.
          ...(error instanceof ProviderError && error.reauth ? { enabled: false } : {}),
        })
        .where(eq(contentSources.id, source.id));
    }
  }
  return total;
}
