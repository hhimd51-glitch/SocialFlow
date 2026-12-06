import "server-only";

import { and, asc, eq, gte, inArray, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accountMetricsDaily, postMetrics, postTargets, posts, socialAccounts } from "@/lib/db/schema";
import { byProvider, type ProviderId } from "@/lib/domain";
import { addLocalDays, localDateKey, startOfLocalDay } from "@/lib/time";

export type AnalyticsAccount = {
  id: string;
  provider: ProviderId;
  name: string;
  sandbox: boolean;
  /** Latest known follower count, and the change since the start of the period. */
  followers: number | null;
  followersDelta: number | null;
};

export type TopPost = {
  postId: string;
  targetId: string;
  caption: string;
  provider: ProviderId;
  accountName: string;
  publishedAt: Date;
  url: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
};

export type AnalyticsData = {
  days: number;
  accounts: AnalyticsAccount[];
  /** One point per calendar day; `values[accountId]` is null on days without a reading. */
  followerSeries: { day: string; values: Record<string, number | null> }[];
  publishedPerDay: { day: string; count: number }[];
  totals: {
    followers: number | null;
    followersDelta: number | null;
    published: number;
    views: number;
    engagement: number;
  };
  topPosts: TopPost[];
  /** False until the first metrics sync has stored anything. */
  hasData: boolean;
};

export async function getAnalytics(
  db: DbOrTx,
  workspace: { id: string; timezone: string },
  days: number,
  now = new Date(),
): Promise<AnalyticsData> {
  const tz = workspace.timezone;
  const periodStart = addLocalDays(startOfLocalDay(now, tz), tz, -(days - 1));
  // Account readings are stored per UTC date.
  const firstUtcDay = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);

  const accounts = byProvider(
    await db
      .select()
      .from(socialAccounts)
      .where(and(eq(socialAccounts.workspaceId, workspace.id), ne(socialAccounts.status, "disabled")))
      .orderBy(asc(socialAccounts.createdAt)),
    (account) => account.provider,
  );
  const accountIds = accounts.map((a) => a.id);

  const readings = accountIds.length
    ? await db
        .select()
        .from(accountMetricsDaily)
        .where(and(inArray(accountMetricsDaily.accountId, accountIds), gte(accountMetricsDaily.day, firstUtcDay)))
        .orderBy(asc(accountMetricsDaily.day))
    : [];

  const published = await db
    .select({ target: postTargets, caption: posts.caption, metrics: postMetrics })
    .from(postTargets)
    .innerJoin(posts, eq(postTargets.postId, posts.id))
    .leftJoin(postMetrics, eq(postMetrics.targetId, postTargets.id))
    .where(
      and(
        eq(postTargets.workspaceId, workspace.id),
        eq(postTargets.status, "published"),
        gte(postTargets.publishedAt, periodStart),
      ),
    );

  /* followers */
  const byAccount = new Map<string, { day: string; followers: number | null }[]>();
  for (const r of readings) {
    const list = byAccount.get(r.accountId) ?? [];
    list.push({ day: r.day, followers: r.followers });
    byAccount.set(r.accountId, list);
  }

  const dayKeys: string[] = [];
  for (let i = days - 1; i >= 0; i--) dayKeys.push(new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  const followerSeries = dayKeys.map((day) => ({
    day,
    values: Object.fromEntries(
      accountIds.map((id) => [id, byAccount.get(id)?.find((r) => r.day === day)?.followers ?? null]),
    ) as Record<string, number | null>,
  }));

  const accountViews: AnalyticsAccount[] = accounts.map((a) => {
    const known = (byAccount.get(a.id) ?? []).filter((r) => r.followers !== null);
    const first = known[0]?.followers ?? null;
    const last = known[known.length - 1]?.followers ?? null;
    return {
      id: a.id,
      provider: a.provider,
      name: a.displayName,
      sandbox: a.sandbox,
      followers: last,
      followersDelta: first !== null && last !== null && known.length > 1 ? last - first : null,
    };
  });

  const withFollowers = accountViews.filter((a) => a.followers !== null);
  const withDelta = accountViews.filter((a) => a.followersDelta !== null);

  /* posts */
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const perDay = new Map<string, number>();
  for (let i = 0; i < days; i++) perDay.set(localDateKey(addLocalDays(periodStart, tz, i), tz), 0);
  let views = 0;
  let engagement = 0;
  const top: TopPost[] = [];

  for (const { target, caption, metrics } of published) {
    if (!target.publishedAt) continue;
    const key = localDateKey(target.publishedAt, tz);
    if (perDay.has(key)) perDay.set(key, perDay.get(key)! + 1);
    views += metrics?.views ?? 0;
    engagement += (metrics?.likes ?? 0) + (metrics?.comments ?? 0);
    const account = accountById.get(target.accountId);
    if (!account) continue;
    top.push({
      postId: target.postId,
      targetId: target.id,
      caption: target.captionOverride ?? caption,
      provider: account.provider,
      accountName: account.displayName,
      publishedAt: target.publishedAt,
      url: target.externalUrl,
      views: metrics?.views ?? null,
      likes: metrics?.likes ?? null,
      comments: metrics?.comments ?? null,
      shares: metrics?.shares ?? null,
    });
  }
  // Best first: by views, then by likes for networks that report no views.
  top.sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || (b.likes ?? -1) - (a.likes ?? -1));

  return {
    days,
    accounts: accountViews,
    followerSeries,
    publishedPerDay: [...perDay].map(([day, count]) => ({ day, count })),
    totals: {
      followers: withFollowers.length ? withFollowers.reduce((sum, a) => sum + a.followers!, 0) : null,
      followersDelta: withDelta.length ? withDelta.reduce((sum, a) => sum + a.followersDelta!, 0) : null,
      published: published.length,
      views,
      engagement,
    },
    topPosts: top.filter((p) => p.views !== null || p.likes !== null).slice(0, 10),
    hasData: readings.length > 0 || top.some((p) => p.views !== null || p.likes !== null),
  };
}
