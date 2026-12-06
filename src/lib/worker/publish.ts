import "server-only";

import { asc, eq, sql } from "drizzle-orm";
import { rowsOf, type Db } from "@/lib/db";
import { mediaAssets, postMedia, postTargets, posts, socialAccounts, type MediaAsset } from "@/lib/db/schema";
import { providerFor } from "@/lib/providers";
import { ProviderError, type FetchLike, type PublishMedia, type PublishResult } from "@/lib/providers/types";
import { getFreshTokens, markNeedsReauth, toAccountRef } from "@/lib/services/accounts";
import { recomputePostStatus, recomputePostStatuses } from "@/lib/services/post-status";
import { logEvent } from "@/lib/services/posts";
import { getStorage } from "@/lib/storage";

/**
 * The publishing half of the worker.
 *
 * A target is claimed by setting a lock that expires on its own, so a worker
 * that dies never blocks a post forever. Claiming uses `FOR UPDATE SKIP
 * LOCKED`: any number of workers can run at once and no two will take the
 * same target.
 */

export const MAX_ATTEMPTS = 5;
/** Consecutive temporary errors tolerated while a post is being processed by the network. */
const MAX_POLL_ERRORS = 12;
const LOCK_SECONDS = 10 * 60;
/** Wait before retry number 1, 2, 3, 4. */
const BACKOFF_SECONDS = [60, 5 * 60, 15 * 60, 60 * 60];

const ts = (date: Date) => sql`${date.toISOString()}::timestamptz`;

/** Claims up to `limit` targets that are due. Returns their ids. */
export async function claimDueTargets(db: Db, opts: { workerId: string; limit: number; now: Date }): Promise<string[]> {
  const now = ts(opts.now);
  const lockUntil = ts(new Date(opts.now.getTime() + LOCK_SECONDS * 1000));
  const result = await db.execute(sql`
    with due as (
      select id from ${postTargets}
      where (
          (status = 'scheduled' and scheduled_at <= ${now})
          or status = 'processing'
        )
        and (next_attempt_at is null or next_attempt_at <= ${now})
        and (locked_until is null or locked_until <= ${now})
      order by coalesce(next_attempt_at, scheduled_at) asc
      limit ${opts.limit}
      for update skip locked
    )
    update ${postTargets} as t
    set locked_until = ${lockUntil},
        locked_by = ${opts.workerId},
        attempts = case when t.status = 'scheduled' then t.attempts + 1 else t.attempts end,
        status = case when t.status = 'scheduled' then 'publishing' else t.status end,
        updated_at = ${now}
    from due
    where t.id = due.id
    returning t.id as id
  `);
  return rowsOf<{ id: string }>(result).map((row) => row.id);
}

/**
 * A target still marked `publishing` after its lock ran out belonged to a
 * worker that died mid-request. Whether the network received the post is
 * unknown, and posting twice is worse than not posting, so it is failed for a
 * person to check rather than retried blindly.
 */
export async function failInterrupted(db: Db, now: Date): Promise<number> {
  const result = await db.execute(sql`
    update ${postTargets}
    set status = 'failed',
        error_code = 'interrupted',
        error_message = 'Publishing was interrupted before the network confirmed it. Check the account, then retry if the post is not there.',
        locked_until = null,
        locked_by = null,
        updated_at = ${ts(now)}
    where status = 'publishing' and locked_until is not null and locked_until <= ${ts(now)}
    returning id, post_id
  `);
  const rows = rowsOf<{ id: string; post_id: string }>(result);
  for (const row of rows) await logEvent(db, row.id, "error", "interrupted");
  await recomputePostStatuses(
    db,
    rows.map((row) => row.post_id),
  );
  return rows.length;
}

function toPublishMedia(row: MediaAsset): PublishMedia {
  const storage = getStorage();
  return {
    kind: row.kind,
    mime: row.mime,
    sizeBytes: row.sizeBytes,
    durationMs: row.durationMs,
    width: row.width,
    height: row.height,
    fileName: row.originalName,
    url: (ttlSeconds) => storage.signedUrl(row.storageKey, ttlSeconds),
    read: (start, end) => storage.readRange(row.storageKey, start, end),
  };
}

export type PublishOutcome = "published" | "processing" | "retry" | "failed" | "skipped";

function backoffSeconds(attempts: number, hint?: number): number {
  const planned = BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1] ?? BACKOFF_SECONDS[0];
  return Math.max(planned, hint ?? 0);
}

/** Publishes (or continues publishing) one claimed target and records what happened. */
export async function publishTarget(
  db: Db,
  targetId: string,
  opts: { deadline: number; now: () => Date; fetch?: FetchLike },
): Promise<PublishOutcome> {
  const fetchImpl = opts.fetch ?? fetch;
  const [row] = await db
    .select({ target: postTargets, post: posts, account: socialAccounts })
    .from(postTargets)
    .innerJoin(posts, eq(postTargets.postId, posts.id))
    .innerJoin(socialAccounts, eq(postTargets.accountId, socialAccounts.id))
    .where(eq(postTargets.id, targetId));
  if (!row) return "skipped";
  const { target, post, account } = row;
  if (target.status !== "publishing" && target.status !== "processing") return "skipped";

  const continuing = target.status === "processing";
  const release = { lockedUntil: null, lockedBy: null, updatedAt: opts.now() };

  const fail = async (code: string, message: string): Promise<PublishOutcome> => {
    await db
      .update(postTargets)
      .set({ ...release, status: "failed", errorCode: code, errorMessage: message, nextAttemptAt: null, providerState: null })
      .where(eq(postTargets.id, targetId));
    await logEvent(db, targetId, "error", code, message);
    await recomputePostStatus(db, post.id);
    return "failed";
  };

  if (account.status !== "active") {
    return fail("account_unavailable", "The account is disconnected or needs to be reconnected.");
  }

  let result: PublishResult;
  try {
    const media = await db
      .select({ media: mediaAssets })
      .from(postMedia)
      .innerJoin(mediaAssets, eq(postMedia.mediaId, mediaAssets.id))
      .where(eq(postMedia.postId, post.id))
      .orderBy(asc(postMedia.position));

    const provider = providerFor(account);
    const tokens = await getFreshTokens(db, account, fetchImpl);
    // Worker bookkeeping lives under `_`-prefixed keys; adapters never see it.
    const { _pollErrors: _ignored, ...adapterState } = target.providerState ?? {};
    void _ignored;

    result = await provider.publish({
      account: toAccountRef(account),
      tokens,
      fetch: fetchImpl,
      caption: target.captionOverride ?? post.caption,
      options: target.options,
      media: media.map((m) => toPublishMedia(m.media)),
      state: continuing ? adapterState : null,
      attempt: target.attempts,
      deadline: opts.deadline,
    });
  } catch (error) {
    if (!(error instanceof ProviderError)) {
      // A bug or an unexpected failure of our own. The network may or may not
      // have been reached, so do not retry on our own initiative.
      const message = error instanceof Error ? error.message : String(error);
      return fail("internal_error", `Unexpected error: ${message}`);
    }

    if (error.reauth) await markNeedsReauth(db, account.id, error.message);

    if (error.retryable) {
      const now = opts.now();
      if (continuing) {
        // The network already has the post in hand; keep polling it with the same state.
        const pollErrors = Number(target.providerState?._pollErrors ?? 0) + 1;
        if (pollErrors <= MAX_POLL_ERRORS) {
          const wait = Math.max(30, error.retryAfterSeconds ?? 0);
          await db
            .update(postTargets)
            .set({
              ...release,
              providerState: { ...(target.providerState ?? {}), _pollErrors: pollErrors },
              nextAttemptAt: new Date(now.getTime() + wait * 1000),
              errorCode: error.code,
              errorMessage: error.message,
            })
            .where(eq(postTargets.id, targetId));
          return "processing";
        }
      } else if (target.attempts < MAX_ATTEMPTS) {
        const wait = backoffSeconds(target.attempts, error.retryAfterSeconds);
        await db
          .update(postTargets)
          .set({
            ...release,
            status: "scheduled",
            providerState: null,
            nextAttemptAt: new Date(now.getTime() + wait * 1000),
            errorCode: error.code,
            errorMessage: error.message,
          })
          .where(eq(postTargets.id, targetId));
        await logEvent(db, targetId, "warn", "retry_scheduled", `${error.message} Next attempt in ${wait} s.`);
        await recomputePostStatus(db, post.id);
        return "retry";
      }
    }
    return fail(error.code, error.message);
  }

  const now = opts.now();
  if (result.status === "published") {
    await db
      .update(postTargets)
      .set({
        ...release,
        status: "published",
        externalId: result.externalId,
        externalUrl: result.url ?? null,
        publishedAt: now,
        nextAttemptAt: null,
        providerState: null,
        errorCode: null,
        errorMessage: null,
      })
      .where(eq(postTargets.id, targetId));
    await logEvent(db, targetId, "info", "published", result.url ?? null);
    await recomputePostStatus(db, post.id);
    return "published";
  }

  await db
    .update(postTargets)
    .set({
      ...release,
      status: "processing",
      providerState: result.state,
      nextAttemptAt: new Date(now.getTime() + Math.max(0, result.pollAfterSeconds) * 1000),
      errorCode: null,
      errorMessage: null,
    })
    .where(eq(postTargets.id, targetId));
  if (!continuing) {
    await logEvent(db, targetId, "info", "processing");
    await recomputePostStatus(db, post.id);
  }
  return "processing";
}

/** Milliseconds until the next target becomes due, if that is within `withinMs`. */
export async function msUntilNextDue(db: Db, now: Date, withinMs: number): Promise<number | null> {
  const horizon = ts(new Date(now.getTime() + withinMs));
  const [row] = rowsOf<{ at: Date | string | null }>(
    await db.execute(sql`
      select min(coalesce(next_attempt_at, scheduled_at)) as at
      from ${postTargets}
      where ((status = 'scheduled' and scheduled_at <= ${horizon}) or status = 'processing')
        and coalesce(next_attempt_at, scheduled_at) <= ${horizon}
        and (locked_until is null or locked_until <= ${ts(now)})
    `),
  );
  if (!row?.at) return null;
  return Math.max(0, new Date(row.at).getTime() - now.getTime());
}
