import "server-only";

import { and, asc, desc, eq, gte, inArray, isNotNull, lt, notInArray, or, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import {
  mediaAssets,
  postMedia,
  postMetrics,
  postTargets,
  posts,
  publishEvents,
  socialAccounts,
  type MediaAsset,
  type SocialAccount,
} from "@/lib/db/schema";
import { byProvider, type PostOrigin, type PostStatus, type ProviderId, type TargetOptions, type TargetStatus } from "@/lib/domain";
import { hasErrors, validateTarget, type TikTokCreatorInfo, type ValidationIssue } from "@/lib/providers/rules";
import { listUsableAccounts } from "./accounts";
import { getMediaRows, toMediaViews, type MediaView } from "./media";
import { recomputePostStatus } from "./post-status";
import { nextSlotsForAccount } from "./queue";

/* ──────────────────────────────── saving ──────────────────────────────── */

export type TargetInput = {
  accountId: string;
  captionOverride?: string | null;
  options: TargetOptions;
};

export type SchedulePlan =
  | { mode: "draft" }
  /** Publish on the worker's next pass. */
  | { mode: "now" }
  | { mode: "at"; at: Date }
  /** Each account gets its own next free queue slot. */
  | { mode: "queue" };

export type SavePostInput = {
  /** Present when editing an existing post. */
  postId?: string;
  caption: string;
  mediaIds: string[];
  targets: TargetInput[];
  schedule: SchedulePlan;
  origin?: PostOrigin;
};

export type SavePostError =
  | "no_targets"
  | "post_not_found"
  /** Already published or being published; its content can no longer change. */
  | "post_locked"
  | "account_unavailable"
  | "media_unavailable"
  | "time_in_past"
  | "no_free_slot"
  | "invalid";

export type SavePostResult =
  | { ok: true; postId: string; scheduledAt: Record<string, string | null> }
  | {
      ok: false;
      error: SavePostError;
      /** For `invalid`: problems per account id. */
      issues?: Record<string, ValidationIssue[]>;
      /** For `account_unavailable` and `no_free_slot`: the account in question. */
      accountId?: string;
    };

type Ctx = { workspaceId: string; userId: string | null; timezone: string };

const IN_FLIGHT: TargetStatus[] = ["publishing", "processing"];
const FROZEN: TargetStatus[] = ["publishing", "processing", "published"];

function mediaFacts(rows: MediaAsset[]) {
  return rows.map((m) => ({
    kind: m.kind,
    mime: m.mime,
    sizeBytes: m.sizeBytes,
    durationMs: m.durationMs,
    width: m.width,
    height: m.height,
  }));
}

/** Runs the per-network checks for every target. Keys are account ids. */
export function validateTargets(
  caption: string,
  media: MediaAsset[],
  targets: TargetInput[],
  accounts: Map<string, SocialAccount>,
): Record<string, ValidationIssue[]> {
  const issues: Record<string, ValidationIssue[]> = {};
  const facts = mediaFacts(media);
  for (const target of targets) {
    const account = accounts.get(target.accountId);
    if (!account) continue;
    const found = validateTarget({
      provider: account.provider,
      caption: target.captionOverride?.trim() ? target.captionOverride : caption,
      options: target.options,
      media: facts,
      creatorInfo: (account.meta.creatorInfo as TikTokCreatorInfo | undefined) ?? null,
    });
    if (found.length) issues[target.accountId] = found;
  }
  return issues;
}

/**
 * Creates or updates a post together with its targets, and puts it on the
 * schedule according to `plan`. All-or-nothing: nothing is written unless
 * every target passes its network's checks (drafts are exempt, so unfinished
 * work can be saved).
 */
export async function savePost(db: Db, ctx: Ctx, input: SavePostInput, now = new Date()): Promise<SavePostResult> {
  const plan = input.schedule;
  const isDraft = plan.mode === "draft";

  // One target per account; the last mention wins.
  const targets = [...new Map(input.targets.map((t) => [t.accountId, t])).values()];
  if (!isDraft && targets.length === 0) return { ok: false, error: "no_targets" };

  const accounts = new Map((await listUsableAccounts(db, ctx.workspaceId)).map((a) => [a.id, a]));
  for (const target of targets) {
    const account = accounts.get(target.accountId);
    // An account that needs reconnecting cannot take new scheduled posts, but may stay on a draft.
    if (!account || (!isDraft && account.status !== "active")) {
      return { ok: false, error: "account_unavailable", accountId: target.accountId };
    }
  }

  const mediaIds = [...new Set(input.mediaIds)];
  const media = await getMediaRows(db, ctx.workspaceId, mediaIds);
  if (media.length !== mediaIds.length || media.some((m) => m.status !== "ready")) {
    return { ok: false, error: "media_unavailable" };
  }

  if (!isDraft) {
    const issues = validateTargets(input.caption, media, targets, accounts);
    if (Object.values(issues).some(hasErrors)) return { ok: false, error: "invalid", issues };
  }

  if (input.postId) {
    const [existing] = await db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.workspaceId, ctx.workspaceId), eq(posts.id, input.postId)));
    if (!existing) return { ok: false, error: "post_not_found" };
    const frozen = await db
      .select({ id: postTargets.id })
      .from(postTargets)
      .where(and(eq(postTargets.postId, input.postId), inArray(postTargets.status, FROZEN)))
      .limit(1);
    if (frozen.length) return { ok: false, error: "post_locked" };
  }

  const times = new Map<string, Date | null>();
  if (plan.mode === "at") {
    // A minute of slack for the time it takes to press the button.
    if (plan.at.getTime() < now.getTime() - 60_000) return { ok: false, error: "time_in_past" };
  }
  for (const target of targets) {
    if (plan.mode === "draft") times.set(target.accountId, null);
    else if (plan.mode === "now") times.set(target.accountId, now);
    else if (plan.mode === "at") times.set(target.accountId, plan.at);
    else {
      const [slot] = await nextSlotsForAccount(db, {
        workspaceId: ctx.workspaceId,
        timezone: ctx.timezone,
        accountId: target.accountId,
        count: 1,
        after: now,
        exceptPostId: input.postId,
      });
      if (!slot) return { ok: false, error: "no_free_slot", accountId: target.accountId };
      times.set(target.accountId, slot);
    }
  }

  const postId = await db.transaction(async (tx) => {
    let id = input.postId;
    if (id) {
      await tx.update(posts).set({ caption: input.caption, updatedAt: now }).where(eq(posts.id, id));
    } else {
      const [created] = await tx
        .insert(posts)
        .values({
          workspaceId: ctx.workspaceId,
          caption: input.caption,
          origin: input.origin ?? "manual",
          createdBy: ctx.userId,
        })
        .returning({ id: posts.id });
      id = created.id;
    }

    await tx.delete(postMedia).where(eq(postMedia.postId, id));
    if (media.length) {
      await tx.insert(postMedia).values(media.map((m, position) => ({ postId: id!, mediaId: m.id, position })));
    }

    const keep = targets.map((t) => t.accountId);
    await tx
      .delete(postTargets)
      .where(and(eq(postTargets.postId, id), keep.length ? notInArray(postTargets.accountId, keep) : undefined));

    for (const target of targets) {
      const scheduledAt = times.get(target.accountId) ?? null;
      const values = {
        status: (isDraft ? "draft" : "scheduled") as TargetStatus,
        scheduledAt,
        captionOverride: target.captionOverride?.trim() ? target.captionOverride : null,
        options: target.options,
        // A re-saved target starts from a clean slate.
        attempts: 0,
        nextAttemptAt: null,
        lockedUntil: null,
        lockedBy: null,
        providerState: null,
        errorCode: null,
        errorMessage: null,
        updatedAt: now,
      };
      await tx
        .insert(postTargets)
        .values({ postId: id, workspaceId: ctx.workspaceId, accountId: target.accountId, ...values })
        .onConflictDoUpdate({ target: [postTargets.postId, postTargets.accountId], set: values });
    }

    await recomputePostStatus(tx, id);
    return id;
  });

  return {
    ok: true,
    postId,
    scheduledAt: Object.fromEntries([...times].map(([accountId, at]) => [accountId, at?.toISOString() ?? null])),
  };
}

/* ──────────────────────────────── actions ──────────────────────────────── */

async function ownPost(db: DbOrTx, workspaceId: string, postId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.workspaceId, workspaceId), eq(posts.id, postId)));
  return row !== undefined;
}

/** Takes everything that has not started publishing off the schedule. Returns how many targets were cancelled. */
export async function cancelPost(db: Db, workspaceId: string, postId: string): Promise<number> {
  if (!(await ownPost(db, workspaceId, postId))) return 0;
  const canceled = await db
    .update(postTargets)
    .set({ status: "canceled", nextAttemptAt: null, updatedAt: new Date() })
    .where(and(eq(postTargets.postId, postId), eq(postTargets.status, "scheduled")))
    .returning({ id: postTargets.id });
  await recomputePostStatus(db, postId);
  return canceled.length;
}

/** Moves the waiting targets of a post to a new time. */
export async function reschedulePost(
  db: Db,
  workspaceId: string,
  postId: string,
  at: Date,
  now = new Date(),
): Promise<"ok" | "not_found" | "time_in_past" | "nothing_to_move"> {
  if (!(await ownPost(db, workspaceId, postId))) return "not_found";
  if (at.getTime() < now.getTime() - 60_000) return "time_in_past";
  const moved = await db
    .update(postTargets)
    .set({ scheduledAt: at, nextAttemptAt: null, attempts: 0, updatedAt: now })
    .where(and(eq(postTargets.postId, postId), eq(postTargets.status, "scheduled")))
    .returning({ id: postTargets.id });
  if (moved.length === 0) return "nothing_to_move";
  await recomputePostStatus(db, postId);
  return "ok";
}

/** Puts a failed (or cancelled) target back on the schedule for the worker's next pass. */
export async function retryTarget(db: Db, workspaceId: string, targetId: string, now = new Date()): Promise<boolean> {
  const retried = await db
    .update(postTargets)
    .set({
      status: "scheduled",
      scheduledAt: now,
      attempts: 0,
      nextAttemptAt: null,
      lockedUntil: null,
      lockedBy: null,
      providerState: null,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(postTargets.workspaceId, workspaceId),
        eq(postTargets.id, targetId),
        inArray(postTargets.status, ["failed", "canceled"]),
      ),
    )
    .returning({ postId: postTargets.postId });
  if (retried.length === 0) return false;
  await logEvent(db, targetId, "info", "retry_requested");
  await recomputePostStatus(db, retried[0].postId);
  return true;
}

/**
 * Removes the post from SocialFlow. What is already live on a network stays
 * there. Refused while a target is mid-publish, to avoid orphaning an upload.
 */
export async function deletePost(db: Db, workspaceId: string, postId: string): Promise<"deleted" | "not_found" | "busy"> {
  if (!(await ownPost(db, workspaceId, postId))) return "not_found";
  const busy = await db
    .select({ id: postTargets.id })
    .from(postTargets)
    .where(and(eq(postTargets.postId, postId), inArray(postTargets.status, IN_FLIGHT)))
    .limit(1);
  if (busy.length) return "busy";
  await db.delete(posts).where(eq(posts.id, postId));
  return "deleted";
}

export async function logEvent(
  db: DbOrTx,
  targetId: string,
  level: "info" | "warn" | "error",
  code: string,
  message?: string | null,
): Promise<void> {
  await db.insert(publishEvents).values({ targetId, level, code, message: message?.slice(0, 1000) ?? null });
}

/* ──────────────────────────────── reading ──────────────────────────────── */

export type TargetView = {
  id: string;
  accountId: string;
  provider: ProviderId;
  accountName: string;
  accountUsername: string | null;
  sandbox: boolean;
  status: TargetStatus;
  scheduledAt: Date | null;
  publishedAt: Date | null;
  externalUrl: string | null;
  captionOverride: string | null;
  options: TargetOptions;
  attempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  metrics: { views: number | null; likes: number | null; comments: number | null; shares: number | null } | null;
};

export type PostView = {
  id: string;
  caption: string;
  status: PostStatus;
  scheduledAt: Date | null;
  origin: PostOrigin;
  createdAt: Date;
  updatedAt: Date;
  media: MediaView[];
  targets: TargetView[];
};

export type PostFilter = {
  statuses?: PostStatus[];
  /** Scheduled at or after. */
  from?: Date;
  /** Scheduled before. */
  to?: Date;
  /** `schedule`: by scheduled time, soonest first. `recent`: newest first, by scheduled time or, without one, by last change. */
  order?: "schedule" | "recent";
  limit?: number;
  withMediaUrls?: boolean;
};

async function hydrate(db: DbOrTx, rows: (typeof posts.$inferSelect)[], withMediaUrls = false): Promise<PostView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const [targetRows, mediaRows] = await Promise.all([
    db
      .select({ target: postTargets, account: socialAccounts, metrics: postMetrics })
      .from(postTargets)
      .innerJoin(socialAccounts, eq(postTargets.accountId, socialAccounts.id))
      .leftJoin(postMetrics, eq(postMetrics.targetId, postTargets.id))
      .where(inArray(postTargets.postId, ids))
      .orderBy(asc(socialAccounts.createdAt)),
    db
      .select({ postId: postMedia.postId, position: postMedia.position, media: mediaAssets })
      .from(postMedia)
      .innerJoin(mediaAssets, eq(postMedia.mediaId, mediaAssets.id))
      .where(inArray(postMedia.postId, ids))
      .orderBy(asc(postMedia.position)),
  ]);

  const views = await toMediaViews(
    mediaRows.map((r) => r.media),
    { withUrls: withMediaUrls },
  );
  const mediaByPost = new Map<string, MediaView[]>();
  mediaRows.forEach((row, index) => {
    const list = mediaByPost.get(row.postId) ?? [];
    list.push(views[index]);
    mediaByPost.set(row.postId, list);
  });

  const targetsByPost = new Map<string, TargetView[]>();
  for (const { target, account, metrics } of byProvider(targetRows, (row) => row.account.provider)) {
    const list = targetsByPost.get(target.postId) ?? [];
    list.push({
      id: target.id,
      accountId: account.id,
      provider: account.provider,
      accountName: account.displayName,
      accountUsername: account.username,
      sandbox: account.sandbox,
      status: target.status,
      scheduledAt: target.scheduledAt,
      publishedAt: target.publishedAt,
      externalUrl: target.externalUrl,
      captionOverride: target.captionOverride,
      options: target.options,
      attempts: target.attempts,
      errorCode: target.errorCode,
      errorMessage: target.errorMessage,
      metrics: metrics
        ? { views: metrics.views, likes: metrics.likes, comments: metrics.comments, shares: metrics.shares }
        : null,
    });
    targetsByPost.set(target.postId, list);
  }

  return rows.map((row) => ({
    id: row.id,
    caption: row.caption,
    status: row.status,
    scheduledAt: row.scheduledAt,
    origin: row.origin,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    media: mediaByPost.get(row.id) ?? [],
    targets: targetsByPost.get(row.id) ?? [],
  }));
}

export async function listPosts(db: DbOrTx, workspaceId: string, filter: PostFilter = {}): Promise<PostView[]> {
  const order = filter.order ?? "schedule";
  const rows = await db
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.workspaceId, workspaceId),
        filter.statuses?.length ? inArray(posts.status, filter.statuses) : undefined,
        filter.from ? gte(posts.scheduledAt, filter.from) : undefined,
        filter.to ? lt(posts.scheduledAt, filter.to) : undefined,
        // A time window only makes sense for posts that have a time.
        filter.from || filter.to ? isNotNull(posts.scheduledAt) : undefined,
      ),
    )
    .orderBy(
      ...(order === "schedule"
        ? [asc(posts.scheduledAt), asc(posts.createdAt)]
        : // Newest first by the time the row shows: when the post goes out, or for a draft, when it was last touched.
          [desc(sql`coalesce(${posts.scheduledAt}, ${posts.updatedAt})`), desc(posts.createdAt)]),
    )
    .limit(filter.limit ?? 200);
  return hydrate(db, rows, filter.withMediaUrls);
}

export async function getPost(db: DbOrTx, workspaceId: string, postId: string): Promise<PostView | null> {
  const rows = await db
    .select()
    .from(posts)
    .where(and(eq(posts.workspaceId, workspaceId), eq(posts.id, postId)));
  return (await hydrate(db, rows, true))[0] ?? null;
}

export type PublishEventView = {
  id: string;
  targetId: string;
  level: "info" | "warn" | "error";
  code: string;
  message: string | null;
  createdAt: Date;
};

export async function listPostEvents(db: DbOrTx, postId: string): Promise<PublishEventView[]> {
  return db
    .select({
      id: publishEvents.id,
      targetId: publishEvents.targetId,
      level: publishEvents.level,
      code: publishEvents.code,
      message: publishEvents.message,
      createdAt: publishEvents.createdAt,
    })
    .from(publishEvents)
    .innerJoin(postTargets, eq(publishEvents.targetId, postTargets.id))
    .where(eq(postTargets.postId, postId))
    .orderBy(desc(publishEvents.createdAt))
    .limit(100);
}

export type PostCounts = Record<PostStatus, number>;

export async function countPostsByStatus(db: DbOrTx, workspaceId: string): Promise<PostCounts> {
  const rows = await db
    .select({ status: posts.status, count: sql<number>`count(*)::int` })
    .from(posts)
    .where(eq(posts.workspaceId, workspaceId))
    .groupBy(posts.status);
  const counts: PostCounts = { draft: 0, scheduled: 0, publishing: 0, published: 0, partial: 0, failed: 0, canceled: 0 };
  for (const row of rows) counts[row.status] = Number(row.count);
  return counts;
}

/* ─────────────────────────────── by time ─────────────────────────────── */

export type TimedTarget = {
  id: string;
  postId: string;
  accountId: string;
  status: TargetStatus;
  /** When it went out, or when it is due. */
  at: Date;
  caption: string;
};

/**
 * Targets that went out or are due inside a time window — one entry per
 * account, each at its own time. This is what the day rail draws; the calendar
 * works per post instead (see listPosts).
 */
export async function listTargetsBetween(db: DbOrTx, workspaceId: string, from: Date, to: Date): Promise<TimedTarget[]> {
  const rows = await db
    .select({
      id: postTargets.id,
      postId: postTargets.postId,
      accountId: postTargets.accountId,
      status: postTargets.status,
      scheduledAt: postTargets.scheduledAt,
      publishedAt: postTargets.publishedAt,
      captionOverride: postTargets.captionOverride,
      caption: posts.caption,
    })
    .from(postTargets)
    .innerJoin(posts, eq(postTargets.postId, posts.id))
    .where(
      and(
        eq(postTargets.workspaceId, workspaceId),
        notInArray(postTargets.status, ["draft", "canceled"]),
        or(
          and(gte(postTargets.scheduledAt, from), lt(postTargets.scheduledAt, to)),
          and(gte(postTargets.publishedAt, from), lt(postTargets.publishedAt, to)),
        ),
      ),
    );
  return rows
    .map((row) => ({
      id: row.id,
      postId: row.postId,
      accountId: row.accountId,
      status: row.status,
      at: (row.publishedAt ?? row.scheduledAt)!,
      caption: row.captionOverride ?? row.caption,
    }))
    .filter((row) => row.at >= from && row.at < to)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** How many publications (one per account) went out since the given moment. */
export async function countPublishedSince(db: DbOrTx, workspaceId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(postTargets)
    .where(
      and(
        eq(postTargets.workspaceId, workspaceId),
        eq(postTargets.status, "published"),
        gte(postTargets.publishedAt, since),
      ),
    );
  return Number(row?.count ?? 0);
}
