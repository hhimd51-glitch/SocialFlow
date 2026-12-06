import "server-only";

import { eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { postTargets, posts } from "@/lib/db/schema";
import type { PostStatus, TargetStatus } from "@/lib/domain";

/**
 * A post's own status is a summary of its targets.
 *
 *  - anything in flight                    → publishing
 *  - otherwise anything still waiting      → scheduled
 *  - otherwise published and failed mixed  → partial
 *  - otherwise the one status they share (cancelled targets do not count
 *    against a post that otherwise went out)
 */
export function summarizeTargets(statuses: TargetStatus[]): PostStatus {
  if (statuses.length === 0) return "draft";
  const has = (s: TargetStatus) => statuses.includes(s);

  if (has("publishing") || has("processing")) return "publishing";
  if (has("scheduled")) return "scheduled";
  if (has("published")) return has("failed") ? "partial" : "published";
  if (has("failed")) return "failed";
  if (has("draft")) return "draft";
  return "canceled";
}

export async function recomputePostStatus(db: DbOrTx, postId: string): Promise<PostStatus | null> {
  const targets = await db
    .select({ status: postTargets.status, scheduledAt: postTargets.scheduledAt })
    .from(postTargets)
    .where(eq(postTargets.postId, postId));

  const status = summarizeTargets(targets.map((t) => t.status));
  // The calendar places a post at the earliest time any live target has.
  const times = targets
    .filter((t) => t.status !== "canceled" && t.scheduledAt)
    .map((t) => t.scheduledAt!.getTime());
  const scheduledAt = times.length ? new Date(Math.min(...times)) : null;

  const updated = await db
    .update(posts)
    .set({ status, scheduledAt, updatedAt: new Date() })
    .where(eq(posts.id, postId))
    .returning({ id: posts.id });
  return updated.length ? status : null;
}

export async function recomputePostStatuses(db: DbOrTx, postIds: string[]): Promise<void> {
  for (const postId of new Set(postIds)) await recomputePostStatus(db, postId);
}

export async function postIdsOfTargets(db: DbOrTx, targetIds: string[]): Promise<string[]> {
  if (targetIds.length === 0) return [];
  const rows = await db
    .selectDistinct({ postId: postTargets.postId })
    .from(postTargets)
    .where(inArray(postTargets.id, targetIds));
  return rows.map((r) => r.postId);
}
