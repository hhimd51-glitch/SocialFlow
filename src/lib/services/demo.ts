import "server-only";

import { randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@/lib/db";
import {
  accountMetricsDaily,
  mediaAssets,
  postMedia,
  postTargets,
  posts,
  publishEvents,
  type SocialAccount,
  type Workspace,
} from "@/lib/db/schema";
import { PROVIDERS, WEEKDAYS, type Locale, type ProviderId, type TargetOptions } from "@/lib/domain";
import { translatorFor } from "@/lib/i18n";
import { sandboxFollowers } from "@/lib/providers/sandbox";
import { getStorage, mediaKey, thumbKey } from "@/lib/storage";
import { addLocalDays, instantFromLocal, localParts, startOfLocalDay } from "@/lib/time";
import { syncAccountInbox, syncAccountMetrics } from "@/lib/worker/sync";
import { createSandboxAccount } from "./accounts";
import { DEMO_CLIP, DEMO_CLIPS } from "./demo-assets";
import { recomputePostStatus } from "./post-status";
import { savePost } from "./posts";
import { addSlots } from "./queue";

/**
 * Fills an empty workspace with something to look at: sandbox accounts for
 * all four networks, queue slots, a little media, ten days of published posts
 * and a few scheduled ones. Everything stays inside SocialFlow — sandbox
 * accounts never talk to a real network.
 */

const DAY_MS = 86_400_000;
const SLOTS = [9 * 60, 13 * 60 + 30, 19 * 60];

const CAPTIONS: Record<Locale, { past: string[]; upcoming: string[]; failed: string; draft: string }> = {
  ru: {
    past: [
      "Утренний выпуск: три новости, которые стоит знать сегодня",
      "Итоги дня: что успели и что переносим на завтра",
      "Рецепт дня: сырники за 15 минут #рецепты",
      "Отвечаем на вопросы из комментариев",
      "Как мы обжариваем кофе: показываем цех изнутри",
      "Подборка недели: пять находок, которые нас удивили",
      "За кадром: как снимается один ролик",
      "Совет дня: как не выгореть к пятнице",
    ],
    upcoming: [
      "Рецепт дня: шакшука на завтрак #рецепты",
      "Итоги дня: главное за сегодня",
      "Утренний выпуск: о чём говорят этим утром",
      "Вопрос подписчика: с чего начать, если не умеешь готовить",
      "Экскурсия по кухне: что где лежит и почему",
    ],
    failed: "Пробный ролик для проверки ошибок #fail",
    draft: "Идея: серия про завтраки разных стран",
  },
  en: {
    past: [
      "Morning edition: three things worth knowing today",
      "Day in review: what got done and what moves to tomorrow",
      "Recipe of the day: pancakes in 15 minutes #recipes",
      "Answering questions from the comments",
      "How we roast coffee: a look inside the workshop",
      "Picks of the week: five finds that surprised us",
      "Behind the scenes: how one clip gets made",
      "Tip of the day: how not to burn out by Friday",
    ],
    upcoming: [
      "Recipe of the day: shakshuka for breakfast #recipes",
      "Day in review: today's highlights",
      "Morning edition: what people are talking about",
      "A follower asks: where to start if you can't cook",
      "Kitchen tour: what goes where, and why",
    ],
    failed: "A test clip for trying out error handling #fail",
    draft: "Idea: a series on breakfasts around the world",
  },
};

function demoOptions(provider: ProviderId): TargetOptions {
  switch (provider) {
    case "tiktok":
      return { privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, allowDuet: false, allowStitch: false };
    case "instagram":
      return { format: "reel", shareToFeed: true };
    case "youtube":
      return { privacy: "public", madeForKids: false };
    case "telegram":
      return {};
  }
}

async function insertFinished(
  db: Db,
  input: {
    workspaceId: string;
    userId: string;
    caption: string;
    mediaId: string;
    at: Date;
    accounts: SocialAccount[];
    failed?: boolean;
  },
): Promise<void> {
  const { at } = input;
  const [post] = await db
    .insert(posts)
    .values({
      workspaceId: input.workspaceId,
      caption: input.caption,
      createdBy: input.userId,
      createdAt: new Date(at.getTime() - 3 * 3_600_000),
      updatedAt: at,
    })
    .returning({ id: posts.id });
  await db.insert(postMedia).values({ postId: post.id, mediaId: input.mediaId, position: 0 });

  for (const account of input.accounts) {
    const message = "The sandbox network rejected this post (the caption contains #fail).";
    const [target] = await db
      .insert(postTargets)
      .values({
        postId: post.id,
        workspaceId: input.workspaceId,
        accountId: account.id,
        status: input.failed ? "failed" : "published",
        scheduledAt: at,
        publishedAt: input.failed ? null : at,
        options: demoOptions(account.provider),
        externalId: input.failed ? null : `sbx_${randomBytes(6).toString("hex")}`,
        attempts: 1,
        errorCode: input.failed ? "sandbox_rejected" : null,
        errorMessage: input.failed ? message : null,
        createdAt: new Date(at.getTime() - 3 * 3_600_000),
        updatedAt: at,
      })
      .returning({ id: postTargets.id });
    await db.insert(publishEvents).values({
      targetId: target.id,
      level: input.failed ? "error" : "info",
      code: input.failed ? "sandbox_rejected" : "published",
      message: input.failed ? message : null,
      createdAt: at,
    });
  }
  await recomputePostStatus(db, post.id);
}

export async function seedDemo(
  db: Db,
  input: { workspace: Workspace; userId: string; locale: Locale },
  now = new Date(),
): Promise<void> {
  const { workspace, userId, locale } = input;
  const tz = workspace.timezone;
  const t = translatorFor(locale);
  const text = CAPTIONS[locale];

  /* accounts and the queue */
  const accounts: SocialAccount[] = [];
  for (const provider of PROVIDERS) {
    accounts.push(
      await createSandboxAccount(db, {
        workspaceId: workspace.id,
        userId,
        provider,
        name: t("accounts.sandboxName", { network: t(`providers.${provider}`) }),
      }),
    );
  }
  for (const minuteOfDay of SLOTS) await addSlots(db, workspace.id, { weekdays: WEEKDAYS, minuteOfDay });

  /* media */
  const storage = getStorage();
  const mediaIds: string[] = [];
  for (const clip of DEMO_CLIPS) {
    const id = randomUUID();
    const key = mediaKey(workspace.id, id, "video/mp4", clip.name);
    const thumb = thumbKey(workspace.id, id);
    const bytes = new Uint8Array(Buffer.from(clip.mp4, "base64"));
    await storage.write(key, bytes, { contentType: "video/mp4" });
    await storage.write(thumb, new Uint8Array(Buffer.from(clip.jpg, "base64")), { contentType: "image/jpeg" });
    await db.insert(mediaAssets).values({
      id,
      workspaceId: workspace.id,
      kind: "video",
      status: "ready",
      storageKey: key,
      thumbKey: thumb,
      mime: "video/mp4",
      sizeBytes: bytes.length,
      durationMs: DEMO_CLIP.durationMs,
      width: DEMO_CLIP.width,
      height: DEMO_CLIP.height,
      originalName: clip.name,
      source: "upload",
      createdBy: userId,
    });
    mediaIds.push(id);
  }
  const media = (n: number) => mediaIds[n % mediaIds.length];

  /* ten days of history: a morning and an evening post, on every account */
  const today = startOfLocalDay(now, tz);
  let count = 0;
  for (let daysAgo = 9; daysAgo >= 0; daysAgo--) {
    const day = localParts(addLocalDays(today, tz, -daysAgo), tz);
    for (const minuteOfDay of [SLOTS[0], SLOTS[2]]) {
      const at = instantFromLocal(tz, day.year, day.month, day.day, minuteOfDay);
      if (at.getTime() > now.getTime() - 10 * 60_000) continue;
      await insertFinished(db, {
        workspaceId: workspace.id,
        userId,
        caption: text.past[count % text.past.length],
        mediaId: media(count),
        at,
        accounts,
      });
      count++;
    }
  }

  /* one that went wrong, to show what an error looks like and how to retry */
  await insertFinished(db, {
    workspaceId: workspace.id,
    userId,
    caption: text.failed,
    mediaId: media(count),
    at: (() => {
      const yesterday = localParts(addLocalDays(today, tz, -1), tz);
      return instantFromLocal(tz, yesterday.year, yesterday.month, yesterday.day, SLOTS[1]);
    })(),
    accounts: accounts.filter((a) => a.provider === "tiktok"),
    failed: true,
  });

  /* what is coming up: each takes the next free slot, exactly as a real post would */
  const ctx = { workspaceId: workspace.id, userId, timezone: tz };
  const targets = accounts.map((account) => ({ accountId: account.id, options: demoOptions(account.provider) }));
  for (const [index, caption] of text.upcoming.entries()) {
    await savePost(db, ctx, { caption, mediaIds: [media(count + index + 1)], targets, schedule: { mode: "queue" } }, now);
  }
  await savePost(db, ctx, { caption: text.draft, mediaIds: [], targets: targets.slice(0, 2), schedule: { mode: "draft" } }, now);

  /* numbers: a month of follower counts, then today's reading, post metrics and comments */
  const todayNumber = Math.floor(now.getTime() / DAY_MS);
  for (const account of accounts) {
    const rows = [];
    for (let back = 29; back >= 1; back--) {
      const dayNumber = todayNumber - back;
      rows.push({
        accountId: account.id,
        day: new Date(dayNumber * DAY_MS).toISOString().slice(0, 10),
        followers: sandboxFollowers(account.id, dayNumber),
        capturedAt: new Date(dayNumber * DAY_MS + 12 * 3_600_000),
      });
    }
    await db.insert(accountMetricsDaily).values(rows).onConflictDoNothing();
    await syncAccountMetrics(db, account);
    await syncAccountInbox(db, account);
  }
}
