import "server-only";

import { createHash, randomBytes } from "node:crypto";
import type { ProviderId } from "@/lib/domain";
import { TIKTOK_PRIVACY_LEVELS } from "@/lib/domain";
import {
  ProviderError,
  type AccountMetrics,
  type ApiContext,
  type InboxEntry,
  type PostMetricsEntry,
  type Provider,
  type PublishedPostRef,
} from "./types";

/**
 * A stand-in for a real network. Sandbox accounts go through exactly the same
 * scheduling, locking, retry and status machinery as real ones, but the
 * "network" is this file: nothing leaves the server.
 *
 * Captions steer the outcome, which makes failure handling easy to try out:
 *   #fail   the post is rejected for good
 *   #flaky  the first attempt fails with a temporary error, the retry succeeds
 */

/** A stable pseudo-random number in [0, 1) derived from a string. */
function unit(seed: string): number {
  return createHash("sha256").update(seed).digest().readUInt32BE(0) / 0x1_0000_0000;
}

const DAY_MS = 86_400_000;

/**
 * The follower count a sandbox account "has" on a given day (days since the
 * epoch): grows a little every day, with some day-to-day wobble. Exported so
 * the demo data can draw a history that lines up with today's reading.
 */
export function sandboxFollowers(accountId: string, day: number): number {
  const base = 800 + Math.floor(unit(`${accountId}:base`) * 4000);
  const perDay = 4 + Math.floor(unit(`${accountId}:growth`) * 30);
  const wobble = Math.floor(unit(`${accountId}:${day}`) * perDay);
  // Counted from a fixed day in 2024, so the series only ever climbs.
  return base + Math.max(0, day - 20_000) * perDay + wobble;
}

const COMMENTS = [
  ["Aigerim", "Очень полезно, спасибо! А будет продолжение?"],
  ["Daniyar", "Сохранил себе, попробую на выходных."],
  ["Madina", "Где можно посмотреть полную версию?"],
  ["Timur", "Круто получилось 🔥"],
  ["Aliya", "Подскажите, сколько это стоит?"],
  ["Yerlan", "Первый раз вижу такой способ, работает!"],
] as const;

export function createSandboxProvider(real: Provider): Provider {
  const id: ProviderId = real.id;

  return {
    id,
    capabilities: real.capabilities,
    connect: real.connect,

    async publish(ctx) {
      if (ctx.caption.includes("#fail")) {
        throw new ProviderError("sandbox_rejected", "The sandbox network rejected this post (the caption contains #fail).");
      }
      if (ctx.caption.includes("#flaky") && ctx.attempt === 1) {
        throw new ProviderError("sandbox_unavailable", "The sandbox network is temporarily unavailable.", {
          retryable: true,
          retryAfterSeconds: 1,
        });
      }
      // Networks with asynchronous processing answer "processing" first; do the same once.
      const asynchronous = id === "tiktok" || id === "instagram" || id === "youtube";
      if (asynchronous && ctx.state === null) {
        return { status: "processing", state: { phase: "sandbox" }, pollAfterSeconds: 1 };
      }
      return { status: "published", externalId: `sbx_${randomBytes(6).toString("hex")}` };
    },

    async creatorInfo(ctx) {
      return {
        nickname: ctx.account.username ?? "sandbox",
        username: ctx.account.username ?? "sandbox",
        privacyLevelOptions: [...TIKTOK_PRIVACY_LEVELS],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoDurationSec: 600,
      };
    },

    async accountMetrics(ctx: ApiContext): Promise<AccountMetrics> {
      const day = Math.floor(Date.now() / DAY_MS);
      const followers = sandboxFollowers(ctx.account.id, day);
      return {
        followers,
        ...(real.capabilities.postMetrics ? { views: followers * 37, likes: followers * 5 } : {}),
        postsCount: 20 + (day % 200),
      };
    },

    async postMetrics(_ctx: ApiContext, posts: PublishedPostRef[]): Promise<Map<string, PostMetricsEntry>> {
      const result = new Map<string, PostMetricsEntry>();
      if (!real.capabilities.postMetrics) return result;
      for (const post of posts) {
        const ageHours = Math.max(0, (Date.now() - (post.publishedAt?.getTime() ?? Date.now())) / 3_600_000);
        // Views arrive fast and then level off.
        const ceiling = 300 + unit(`${post.externalId}:ceiling`) * 9000;
        const views = Math.round(ceiling * (1 - Math.exp(-ageHours / 18)));
        result.set(post.externalId, {
          views,
          likes: Math.round(views * (0.04 + unit(`${post.externalId}:likes`) * 0.08)),
          comments: Math.round(views * 0.006),
          shares: Math.round(views * 0.004),
        });
      }
      return result;
    },

    async inbox(ctx: ApiContext, posts: PublishedPostRef[]): Promise<InboxEntry[]> {
      if (real.capabilities.comments === "none") return [];
      const entries: InboxEntry[] = [];
      for (const post of posts.slice(0, 3)) {
        const published = post.publishedAt?.getTime() ?? Date.now();
        for (let i = 0; i < 2; i++) {
          const pick = COMMENTS[Math.floor(unit(`${post.externalId}:${i}`) * COMMENTS.length)];
          const sentAt = new Date(published + (i + 1) * 17 * 60_000);
          if (sentAt.getTime() > Date.now()) continue;
          entries.push({
            kind: "comment",
            externalId: `${post.externalId}_c${i}`,
            threadId: post.externalId,
            targetId: post.targetId,
            contextTitle: post.title,
            contextUrl: post.url ?? undefined,
            authorId: `sbx_${pick[0].toLowerCase()}`,
            authorName: pick[0],
            body: pick[1],
            direction: "in",
            sentAt,
          });
        }
      }
      void ctx;
      return entries;
    },

    async reply() {
      return { externalId: `sbx_r${randomBytes(6).toString("hex")}`, sentAt: new Date() };
    },
  };
}
