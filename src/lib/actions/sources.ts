"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { contentSources } from "@/lib/db/schema";
import { SOURCE_MODES } from "@/lib/domain";
import { parseFolderId } from "@/lib/drive/client";
import { ProviderError } from "@/lib/providers";
import { listUsableAccounts } from "@/lib/services/accounts";
import {
  deleteSource,
  driveClientFor,
  getSource,
  syncSource,
  updateSource,
  type SyncReport,
} from "@/lib/services/sources";
import { isUuid } from "@/lib/utils";
import { targetOptionsSchema } from "./schemas";
import { fail, inWorkspace, type Result } from "./shared";

const sourceInput = z.object({
  /** A Drive folder link or id; empty keeps the folder that is already set. */
  folder: z.string().max(500),
  accountIds: z.array(z.guid()).max(50),
  accountOptions: z.record(z.guid(), targetOptionsSchema),
  mode: z.enum(SOURCE_MODES),
  captionTemplate: z.string().max(2200),
  enabled: z.boolean(),
});

export async function updateSourceAction(slug: string, sourceId: unknown, input: unknown): Promise<Result> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    const parsed = sourceInput.safeParse(input);
    if (!isUuid(sourceId) || !parsed.success) return fail("folder_invalid");
    const source = await getSource(db, access.workspace.id, sourceId);
    if (!source) return fail("notFound");

    let { folderId, folderName } = source.config;
    const typed = parsed.data.folder.trim();
    if (typed) {
      const id = parseFolderId(typed);
      if (!id) return fail("folder_invalid");
      if (id !== folderId) {
        // Ask Drive, so a typo or a folder the connected account cannot see is caught now, not at the first sync.
        try {
          const folder = await (await driveClientFor(db, source)).folder(id);
          if (!folder) return fail("folder_not_found");
          folderId = folder.id;
          folderName = folder.name;
        } catch (error) {
          if (error instanceof ProviderError) return fail(error.reauth ? "reauth" : "sync_failed", error.message);
          throw error;
        }
      }
    }

    const usable = new Set((await listUsableAccounts(db, access.workspace.id)).map((account) => account.id));
    const accountIds = parsed.data.accountIds.filter((id) => usable.has(id));
    await updateSource(db, access.workspace.id, source.id, {
      config: {
        folderId,
        folderName,
        accountIds,
        accountOptions: Object.fromEntries(
          Object.entries(parsed.data.accountOptions).filter(([id]) => accountIds.includes(id)),
        ),
        mode: parsed.data.mode,
        captionTemplate: parsed.data.captionTemplate.trim() || "{name}",
      },
      // Nothing to import from until a folder is chosen.
      enabled: parsed.data.enabled && folderId !== "",
    });
    refresh();
    return { ok: true };
  });
}

/** "Check now": imports whatever is new in the folder without waiting for the next scheduled pass. */
export async function syncSourceAction(slug: string, sourceId: unknown): Promise<Result<{ report: SyncReport }>> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(sourceId)) return fail("notFound");
    const source = await getSource(db, access.workspace.id, sourceId);
    if (!source) return fail("notFound");
    try {
      const report = await syncSource(db, source, { deadline: Date.now() + 40_000 });
      refresh();
      return { ok: true, report };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await db
        .update(contentSources)
        .set({ lastError: message.slice(0, 500), lastSyncedAt: new Date() })
        .where(eq(contentSources.id, source.id));
      refresh();
      if (error instanceof ProviderError && error.reauth) return fail("reauth");
      return fail("sync_failed", message);
    }
  });
}

export async function deleteSourceAction(slug: string, sourceId: unknown): Promise<Result> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    if (!isUuid(sourceId)) return fail("notFound");
    await deleteSource(db, access.workspace.id, sourceId);
    refresh();
    return { ok: true };
  });
}
