"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import {
  beginUpload,
  completeUpload,
  deleteMedia,
  listMedia,
  type BeginUploadResult,
  type MediaView,
} from "@/lib/services/media";
import { fail, inWorkspace, type Fail, type Result } from "./shared";
import { isUuid } from "@/lib/utils";

const MEDIA_PAGE = 48;

const uploadInput = z.object({
  name: z.string().max(300),
  mime: z.string().max(100),
  sizeBytes: z.number().nonnegative(),
  durationMs: z.number().nullish(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  withThumb: z.boolean(),
});

/** Step one of an upload: reserve the file and get the signed tickets the browser uploads with. */
export async function beginUploadAction(slug: string, input: unknown): Promise<BeginUploadResult | Fail> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    const parsed = uploadInput.safeParse(input);
    if (!parsed.success) return fail("unsupported_type");
    return beginUpload(db, { workspaceId: access.workspace.id, userId: access.user.id }, parsed.data);
  });
}

/** Step two, after the browser has sent the bytes to storage. */
export async function completeUploadAction(slug: string, mediaId: unknown): Promise<Result<{ media: MediaView }>> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(mediaId)) return fail("upload_failed");
    const media = await completeUpload(db, access.workspace.id, mediaId);
    if (!media) return fail("upload_failed");
    refresh();
    return { ok: true, media };
  });
}

export async function deleteMediaAction(slug: string, mediaId: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(mediaId)) return fail("notFound");
    const outcome = await deleteMedia(db, access.workspace.id, mediaId);
    if (outcome === "in_use") return fail("in_use");
    if (outcome === "not_found") return fail("notFound");
    refresh();
    return { ok: true };
  });
}

/** A page of the media library, newest first; `before` continues after the last item already shown. */
export async function listMediaAction(slug: string, before?: unknown): Promise<Result<{ items: MediaView[] }>> {
  return inWorkspace(slug, "viewer", async ({ access, db }) => {
    const cursor = typeof before === "string" || before instanceof Date ? new Date(before) : undefined;
    const items = await listMedia(db, access.workspace.id, {
      limit: MEDIA_PAGE,
      before: cursor && !Number.isNaN(cursor.getTime()) ? cursor : undefined,
      withUrls: true,
    });
    return { ok: true, items };
  });
}

