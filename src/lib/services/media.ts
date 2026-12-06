import "server-only";

import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db, DbOrTx } from "@/lib/db";
import { mediaAssets, postMedia, type MediaAsset } from "@/lib/db/schema";
import type { MediaKind, MediaSource, MediaStatus } from "@/lib/domain";
import { getStorage, mediaKey, thumbKey, type UploadTicket } from "@/lib/storage";

export const ACCEPTED_MIMES: Record<string, MediaKind> = {
  "video/mp4": "video",
  "video/quicktime": "video",
  "video/webm": "video",
  "image/jpeg": "image",
  "image/png": "image",
  "image/webp": "image",
};

/** Upper bound for one uploaded file. The storage plan may be stricter (Supabase Free: 50 MB). */
export function maxUploadBytes(): number {
  const mb = Number(process.env.NEXT_PUBLIC_MAX_UPLOAD_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 512) * 1024 * 1024;
}

export type MediaView = {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  mime: string;
  sizeBytes: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  originalName: string;
  source: MediaSource;
  createdAt: Date;
  /** Signed, short-lived. Present only when the caller asked for playable URLs. */
  url: string | null;
  thumbUrl: string | null;
};

const VIEW_URL_TTL = 2 * 3600;

/** Turns rows into views, signing all thumbnail (and optionally file) URLs in one batch. */
export async function toMediaViews(rows: MediaAsset[], opts: { withUrls?: boolean } = {}): Promise<MediaView[]> {
  const ready = rows.filter((row) => row.status === "ready");
  const keys = new Set<string>();
  for (const row of ready) {
    if (row.thumbKey) keys.add(row.thumbKey);
    // Images are their own thumbnail.
    if (opts.withUrls || (row.kind === "image" && !row.thumbKey)) keys.add(row.storageKey);
  }
  const signed = keys.size ? await getStorage().signedUrls([...keys], VIEW_URL_TTL) : new Map<string, string>();

  return rows.map((row) => {
    const fileUrl = signed.get(row.storageKey) ?? null;
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      mime: row.mime,
      sizeBytes: row.sizeBytes,
      durationMs: row.durationMs,
      width: row.width,
      height: row.height,
      originalName: row.originalName,
      source: row.source,
      createdAt: row.createdAt,
      url: opts.withUrls ? fileUrl : null,
      thumbUrl: (row.thumbKey ? signed.get(row.thumbKey) : undefined) ?? (row.kind === "image" ? fileUrl : null),
    };
  });
}

export type BeginUploadInput = {
  name: string;
  mime: string;
  sizeBytes: number;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  /** The browser extracted a poster frame and will upload it as well. */
  withThumb: boolean;
};

export type BeginUploadResult =
  | { ok: true; mediaId: string; upload: UploadTicket; thumbUpload: UploadTicket | null }
  | { ok: false; error: "unsupported_type" | "too_large" | "empty" };

/**
 * Reserves a media row and hands the browser signed upload tickets. The file
 * goes from the browser straight to storage; it never passes through this server.
 */
export async function beginUpload(
  db: Db,
  ctx: { workspaceId: string; userId: string | null },
  input: BeginUploadInput,
): Promise<BeginUploadResult> {
  const mime = input.mime.toLowerCase();
  const kind = ACCEPTED_MIMES[mime];
  if (!kind) return { ok: false, error: "unsupported_type" };
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) return { ok: false, error: "empty" };
  if (input.sizeBytes > maxUploadBytes()) return { ok: false, error: "too_large" };

  const id = randomUUID();
  const storageKey = mediaKey(ctx.workspaceId, id, mime, input.name);
  const thumb = input.withThumb ? thumbKey(ctx.workspaceId, id) : null;
  const positive = (n: number | null | undefined) => (n && Number.isFinite(n) && n > 0 ? Math.round(n) : null);

  await db.insert(mediaAssets).values({
    id,
    workspaceId: ctx.workspaceId,
    kind,
    status: "uploading",
    storageKey,
    thumbKey: thumb,
    mime,
    sizeBytes: Math.round(input.sizeBytes),
    durationMs: kind === "video" ? positive(input.durationMs) : null,
    width: positive(input.width),
    height: positive(input.height),
    originalName: input.name.slice(0, 200) || "file",
    source: "upload",
    createdBy: ctx.userId,
  });

  const storage = getStorage();
  const [upload, thumbUpload] = await Promise.all([
    storage.createUpload(storageKey, { contentType: mime, sizeBytes: input.sizeBytes }),
    thumb ? storage.createUpload(thumb, { contentType: "image/jpeg", sizeBytes: 200_000 }) : null,
  ]);
  return { ok: true, mediaId: id, upload, thumbUpload };
}

/** Called by the browser when its upload finished. Trusts storage, not the browser, about what arrived. */
export async function completeUpload(db: Db, workspaceId: string, mediaId: string): Promise<MediaView | null> {
  const [row] = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspaceId, workspaceId), eq(mediaAssets.id, mediaId)));
  if (!row) return null;

  const storage = getStorage();
  const stat = await storage.stat(row.storageKey);
  if (!stat || stat.sizeBytes === 0) {
    await db
      .update(mediaAssets)
      .set({ status: "failed", error: "The file did not arrive in storage." })
      .where(eq(mediaAssets.id, mediaId));
    return null;
  }
  const hasThumb = row.thumbKey ? (await storage.stat(row.thumbKey)) !== null : false;

  const [updated] = await db
    .update(mediaAssets)
    .set({ status: "ready", sizeBytes: stat.sizeBytes, thumbKey: hasThumb ? row.thumbKey : null, error: null })
    .where(eq(mediaAssets.id, mediaId))
    .returning();
  return (await toMediaViews([updated], { withUrls: true }))[0];
}

export async function listMedia(
  db: DbOrTx,
  workspaceId: string,
  opts: { limit?: number; before?: Date; withUrls?: boolean } = {},
): Promise<MediaView[]> {
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.workspaceId, workspaceId),
        eq(mediaAssets.status, "ready"),
        opts.before ? lt(mediaAssets.createdAt, opts.before) : undefined,
      ),
    )
    .orderBy(desc(mediaAssets.createdAt))
    .limit(opts.limit ?? 60);
  return toMediaViews(rows, { withUrls: opts.withUrls });
}

export async function getMediaRows(db: DbOrTx, workspaceId: string, ids: string[]): Promise<MediaAsset[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspaceId, workspaceId), inArray(mediaAssets.id, ids)));
  // Keep the caller's order.
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is MediaAsset => row !== undefined);
}

export type DeleteMediaResult = "deleted" | "in_use" | "not_found";

/** Files attached to a post stay until the post is gone. */
export async function deleteMedia(db: Db, workspaceId: string, mediaId: string): Promise<DeleteMediaResult> {
  const [row] = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspaceId, workspaceId), eq(mediaAssets.id, mediaId)));
  if (!row) return "not_found";

  const [used] = await db.select({ postId: postMedia.postId }).from(postMedia).where(eq(postMedia.mediaId, mediaId)).limit(1);
  if (used) return "in_use";

  await db.delete(mediaAssets).where(eq(mediaAssets.id, mediaId));
  try {
    await getStorage().remove([row.storageKey, ...(row.thumbKey ? [row.thumbKey] : [])]);
  } catch {
    // The row is gone, which is what the user asked for; an orphaned object only costs storage.
  }
  return "deleted";
}
