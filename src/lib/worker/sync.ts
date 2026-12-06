import "server-only";

import { and, asc, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  accountMetricsDaily,
  inboxItems,
  postMetrics,
  postTargets,
  posts,
  socialAccounts,
  type SocialAccount,
} from "@/lib/db/schema";
import { providerFor } from "@/lib/providers";
import { ProviderError, type FetchLike, type InboxEntry, type PublishedPostRef } from "@/lib/providers/types";
import { apiContextFor, markNeedsReauth } from "@/lib/services/accounts";

/**
 * Background reads: follower counts, post numbers, comments and messages.
 * Everything here is best effort — one account failing never stops the others,
 * and a missing permission just means that feature stays empty for the account.
 */

const DAY_MS = 86_400_000;

async function activeAccounts(db: Db): Promise<SocialAccount[]> {
  return db
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.status, "active"))
    // Least recently synced first, so a run cut short by the time budget is fair over time.
    .orderBy(sql`${socialAccounts.lastSyncedAt} asc nulls first`, asc(socialAccounts.createdAt));
}

/** Our published posts on the account, newest first: what metrics and comments are fetched for. */
export async function publishedPosts(db: Db, accountId: string, limit = 50, sinceDays = 60): Promise<PublishedPostRef[]> {
  const rows = await db
    .select({
      targetId: postTargets.id,
      externalId: postTargets.externalId,
      url: postTargets.externalUrl,
      publishedAt: postTargets.publishedAt,
      captionOverride: postTargets.captionOverride,
      caption: posts.caption,
    })
    .from(postTargets)
    .innerJoin(posts, eq(postTargets.postId, posts.id))
    .where(
      and(
        eq(postTargets.accountId, accountId),
        eq(postTargets.status, "published"),
        isNotNull(postTargets.externalId),
        gte(postTargets.publishedAt, new Date(Date.now() - sinceDays * DAY_MS)),
      ),
    )
    .orderBy(desc(postTargets.publishedAt))
    .limit(limit);
  return rows.map((row) => ({
    targetId: row.targetId,
    externalId: row.externalId!,
    url: row.url,
    publishedAt: row.publishedAt,
    title: (row.captionOverride ?? row.caption).split(/\r?\n/)[0].slice(0, 80),
  }));
}

/** True when the error means "skip this account for now" rather than "something is broken". */
async function absorb(db: Db, account: SocialAccount, error: unknown): Promise<void> {
  if (error instanceof ProviderError) {
    if (error.reauth) await markNeedsReauth(db, account.id, error.message);
    return;
  }
  console.error(`[sync] ${account.provider} ${account.id}:`, error);
}

export async function syncAccountMetrics(db: Db, account: SocialAccount, fetchImpl: FetchLike = fetch): Promise<boolean> {
  const provider = providerFor(account);
  if (!provider.accountMetrics && !provider.postMetrics) return false;
  const ctx = await apiContextFor(db, account, fetchImpl);

  if (provider.accountMetrics) {
    const m = await provider.accountMetrics(ctx);
    const day = new Date().toISOString().slice(0, 10);
    const values = {
      followers: m.followers ?? null,
      views: m.views ?? null,
      likes: m.likes ?? null,
      postsCount: m.postsCount ?? null,
      capturedAt: new Date(),
    };
    await db
      .insert(accountMetricsDaily)
      .values({ accountId: account.id, day, ...values })
      .onConflictDoUpdate({ target: [accountMetricsDaily.accountId, accountMetricsDaily.day], set: values });
  }

  if (provider.postMetrics) {
    const published = await publishedPosts(db, account.id);
    if (published.length) {
      const metrics = await provider.postMetrics(ctx, published);
      for (const post of published) {
        const m = metrics.get(post.externalId);
        if (!m) continue;
        const values = {
          views: m.views ?? null,
          likes: m.likes ?? null,
          comments: m.comments ?? null,
          shares: m.shares ?? null,
          updatedAt: new Date(),
        };
        await db
          .insert(postMetrics)
          .values({ targetId: post.targetId, ...values })
          .onConflictDoUpdate({ target: postMetrics.targetId, set: values });
      }
    }
  }

  await db.update(socialAccounts).set({ lastSyncedAt: new Date() }).where(eq(socialAccounts.id, account.id));
  return true;
}

export async function syncAllMetrics(db: Db, opts: { deadline: number; fetch?: FetchLike }): Promise<number> {
  let synced = 0;
  for (const account of await activeAccounts(db)) {
    if (Date.now() >= opts.deadline) break;
    try {
      if (await syncAccountMetrics(db, account, opts.fetch)) synced++;
    } catch (error) {
      await absorb(db, account, error);
    }
  }
  return synced;
}

/** Stores inbox entries, leaving alone the ones already known (and whatever status a person gave them). */
export async function storeInboxEntries(db: Db, account: SocialAccount, entries: InboxEntry[]): Promise<number> {
  if (entries.length === 0) return 0;
  const inserted = await db
    .insert(inboxItems)
    .values(
      entries.map((entry) => ({
        workspaceId: account.workspaceId,
        accountId: account.id,
        kind: entry.kind,
        externalId: entry.externalId,
        threadId: entry.threadId,
        parentExternalId: entry.parentExternalId ?? null,
        targetId: entry.targetId ?? null,
        contextTitle: entry.contextTitle ?? null,
        contextUrl: entry.contextUrl ?? null,
        authorId: entry.authorId ?? null,
        authorName: entry.authorName.slice(0, 200),
        authorAvatarUrl: entry.authorAvatarUrl ?? null,
        body: entry.body.slice(0, 8000),
        direction: entry.direction,
        // Our own replies need no attention.
        status: entry.direction === "out" ? ("done" as const) : ("open" as const),
        sentAt: entry.sentAt,
      })),
    )
    .onConflictDoNothing({ target: [inboxItems.accountId, inboxItems.kind, inboxItems.externalId] })
    .returning({ id: inboxItems.id });
  return inserted.length;
}

export async function syncAccountInbox(db: Db, account: SocialAccount, fetchImpl: FetchLike = fetch): Promise<number> {
  const provider = providerFor(account);
  if (!provider.inbox) return 0;
  const ctx = await apiContextFor(db, account, fetchImpl);
  const entries = await provider.inbox(ctx, await publishedPosts(db, account.id, 30));
  return storeInboxEntries(db, account, entries);
}

export async function syncAllInboxes(db: Db, opts: { deadline: number; fetch?: FetchLike }): Promise<number> {
  let added = 0;
  for (const account of await activeAccounts(db)) {
    if (Date.now() >= opts.deadline) break;
    try {
      added += await syncAccountInbox(db, account, opts.fetch);
    } catch (error) {
      await absorb(db, account, error);
    }
  }
  return added;
}

/**
 * Touches every account's tokens so that the ones nearing expiry get renewed
 * even when nothing is being published. Instagram's 60-day tokens in
 * particular die for good if they are never refreshed.
 */
export async function keepTokensAlive(db: Db, opts: { deadline: number; fetch?: FetchLike }): Promise<void> {
  for (const account of await activeAccounts(db)) {
    if (Date.now() >= opts.deadline) break;
    if (account.sandbox) continue;
    try {
      await apiContextFor(db, account, opts.fetch);
    } catch (error) {
      await absorb(db, account, error);
    }
  }
}
