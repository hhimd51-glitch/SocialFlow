"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { socialAccounts } from "@/lib/db/schema";
import { ProviderError } from "@/lib/providers";
import { markNeedsReauth } from "@/lib/services/accounts";
import { replyToItem, setInboxStatus } from "@/lib/services/inbox";
import { isUuid } from "@/lib/utils";
import { syncAccountInbox } from "@/lib/worker/sync";
import { fail, inWorkspace, type Result } from "./shared";

export async function replyInboxAction(slug: string, itemId: unknown, text: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(itemId) || typeof text !== "string") return fail("not_found");
    const result = await replyToItem(db, access.workspace.id, itemId, text.slice(0, 4000));
    if (result.ok) refresh();
    return result;
  });
}

export async function setInboxStatusAction(slug: string, itemId: unknown, status: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(itemId) || (status !== "open" && status !== "done")) return fail("not_found");
    await setInboxStatus(db, access.workspace.id, itemId, status);
    refresh();
    return { ok: true };
  });
}

/** Fetches new comments and messages for this workspace's accounts right now. */
export async function refreshInboxAction(slug: string): Promise<Result<{ added: number }>> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    const accounts = await db
      .select()
      .from(socialAccounts)
      .where(and(eq(socialAccounts.workspaceId, access.workspace.id), eq(socialAccounts.status, "active")));

    const deadline = Date.now() + 25_000;
    let added = 0;
    for (const account of accounts) {
      if (Date.now() > deadline) break;
      try {
        added += await syncAccountInbox(db, account);
      } catch (error) {
        // One account failing (a missing permission, a network hiccup) should not hide the others' news.
        if (error instanceof ProviderError) {
          if (error.reauth) await markNeedsReauth(db, account.id, error.message);
        } else {
          console.error(`[inbox] ${account.provider} ${account.id}:`, error);
        }
      }
    }
    refresh();
    return { ok: true, added };
  });
}
