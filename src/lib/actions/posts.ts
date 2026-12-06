"use server";

import { refresh } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { ProviderError } from "@/lib/providers";
import type { TikTokCreatorInfo } from "@/lib/providers/rules";
import { getAccount, getTikTokCreatorInfo } from "@/lib/services/accounts";
import { cancelPost, deletePost, retryTarget, savePost, type SavePostResult } from "@/lib/services/posts";
import { runTick } from "@/lib/worker/tick";
import { targetOptionsSchema } from "./schemas";
import { fail, inWorkspace, type Fail, type Result } from "./shared";
import { isUuid } from "@/lib/utils";

const postInput = z.object({
  postId: z.guid().optional(),
  caption: z.string().max(20_000),
  mediaIds: z.array(z.guid()).max(10),
  targets: z
    .array(z.object({ accountId: z.guid(), captionOverride: z.string().max(20_000).nullish(), options: targetOptionsSchema }))
    .max(50),
  schedule: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("draft") }),
    z.object({ mode: z.literal("now") }),
    z.object({ mode: z.literal("queue") }),
    z.object({ mode: z.literal("at"), at: z.iso.datetime() }),
  ]),
});

/**
 * Publishes what is due without waiting for the next scheduled tick, after
 * the response has gone out. "Publish now" should mean now, whatever the cron
 * interval of the deployment is. The worker's locks make it safe for this to
 * overlap with a regular tick.
 */
function publishSoon() {
  after(async () => {
    try {
      await runTick(await getDb(), { publishOnly: true, budgetMs: 40_000 });
    } catch (error) {
      console.error("[posts] immediate publish:", error);
    }
  });
}

export async function savePostAction(slug: string, input: unknown): Promise<SavePostResult | Fail> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    const parsed = postInput.safeParse(input);
    if (!parsed.success) return fail("invalid");
    const { schedule, ...post } = parsed.data;

    const result = await savePost(
      db,
      { workspaceId: access.workspace.id, userId: access.user.id, timezone: access.workspace.timezone },
      { ...post, schedule: schedule.mode === "at" ? { mode: "at", at: new Date(schedule.at) } : schedule },
    );
    if (result.ok) {
      if (schedule.mode === "now") publishSoon();
      refresh();
    }
    return result;
  });
}

/** Takes a scheduled post off the schedule. Targets that already went out stay as they are. */
export async function cancelPostAction(slug: string, postId: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(postId)) return fail("notFound");
    await cancelPost(db, access.workspace.id, postId);
    refresh();
    return { ok: true };
  });
}

export async function deletePostAction(slug: string, postId: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(postId)) return fail("notFound");
    const outcome = await deletePost(db, access.workspace.id, postId);
    if (outcome === "busy") return fail("busy");
    if (outcome === "not_found") return fail("notFound");
    return { ok: true };
  });
}

export async function retryTargetAction(slug: string, targetId: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(targetId)) return fail("notFound");
    const retried = await retryTarget(db, access.workspace.id, targetId);
    if (!retried) return fail("notFound");
    publishSoon();
    refresh();
    return { ok: true };
  });
}

/** What TikTok currently allows this creator: who may see a post, which interactions exist, how long a video may be. */
export async function tiktokCreatorInfoAction(
  slug: string,
  accountId: unknown,
): Promise<Result<{ info: TikTokCreatorInfo }>> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    if (!isUuid(accountId)) return fail("notFound");
    const account = await getAccount(db, access.workspace.id, accountId);
    if (!account || account.provider !== "tiktok") return fail("notFound");
    try {
      const info = await getTikTokCreatorInfo(db, account);
      return info ? { ok: true, info } : fail("load_failed");
    } catch (error) {
      if (error instanceof ProviderError) return fail("load_failed", error.message);
      throw error;
    }
  });
}
