import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { cancelPost, deletePost, getPost, listPostEvents, listPosts, reschedulePost, retryTarget, savePost } from "@/lib/services/posts";
import { addSlots } from "@/lib/services/queue";
import { instantFromLocal, toDateTimeLocalValue } from "@/lib/time";
import { claimDueTargets, failInterrupted } from "@/lib/worker/publish";
import { runTick, tryStartJob } from "@/lib/worker/tick";
import { createTestDb, seedAccount, seedMedia, seedWorkspace } from "./helpers/db";
import { createTestStorage, patternBytes } from "./helpers/storage";

const TZ = "Asia/Almaty";

let db: Db;
let closeDb: () => Promise<void>;
let closeStorage: () => Promise<void>;
let putFile: (key: string) => Promise<void>;

beforeAll(async () => {
  ({ db, close: closeDb } = await createTestDb());
  const s = await createTestStorage();
  closeStorage = s.close;
  putFile = (key) => s.storage.write(key, patternBytes(4096), { contentType: "video/mp4" });
});
afterAll(async () => {
  await closeStorage();
  await closeDb();
});

/** A clock that starts at `start` and then runs in real time, so in-tick waits make progress. */
function clockFrom(start: Date): () => Date {
  const t0 = Date.now();
  return () => new Date(start.getTime() + (Date.now() - t0));
}

type World = Awaited<ReturnType<typeof setup>>;

async function setup() {
  const ws = await seedWorkspace(db, { timezone: TZ });
  const ctx = { workspaceId: ws.workspaceId, userId: ws.userId, timezone: TZ };
  const tiktok = await seedAccount(db, ws.workspaceId, "tiktok");
  const telegram = await seedAccount(db, ws.workspaceId, "telegram");
  const media = await seedMedia(db, ws.workspaceId);
  await putFile(media.storageKey);
  // Three slots a day, every day, shared by all accounts.
  for (const time of [9 * 60, 13 * 60 + 30, 19 * 60]) {
    await addSlots(db, ws.workspaceId, { weekdays: [1, 2, 3, 4, 5, 6, 7], minuteOfDay: time });
  }
  const targets = [
    { accountId: tiktok.id, options: { privacyLevel: "SELF_ONLY" as const } },
    { accountId: telegram.id, options: {} },
  ];
  return { ...ws, ctx, tiktok, telegram, media, targets };
}

async function statuses(postId: string) {
  const rows = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, postId));
  return Object.fromEntries(rows.map((r) => [r.accountId, r.status]));
}

describe("scheduling a post", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });

  it("puts every account on its next free queue slot", async () => {
    const now = instantFromLocal(TZ, 2026, 12, 7, 11 * 60); // Monday 11:00
    const first = await savePost(db, w.ctx, { caption: "one", mediaIds: [w.media.id], targets: w.targets, schedule: { mode: "queue" } }, now);
    const second = await savePost(db, w.ctx, { caption: "two", mediaIds: [w.media.id], targets: w.targets, schedule: { mode: "queue" } }, now);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    const local = (iso: string | null) => toDateTimeLocalValue(new Date(iso!), TZ);
    expect(local(first.scheduledAt[w.tiktok.id])).toBe("2026-12-07T13:30");
    expect(local(first.scheduledAt[w.telegram.id])).toBe("2026-12-07T13:30");
    // The 13:30 slot is taken now, so the second post moves on to 19:00.
    expect(local(second.scheduledAt[w.tiktok.id])).toBe("2026-12-07T19:00");

    const post = await getPost(db, w.workspaceId, first.postId);
    expect(post?.status).toBe("scheduled");
    expect(post?.scheduledAt?.toISOString()).toBe(first.scheduledAt[w.tiktok.id]);
    expect(post?.media).toHaveLength(1);
    expect(post?.targets.map((t) => t.provider).sort()).toEqual(["telegram", "tiktok"]);
  });

  it("refuses a post that a network would reject, and says why", async () => {
    const result = await savePost(db, w.ctx, {
      caption: "x".repeat(1100),
      mediaIds: [w.media.id],
      // No TikTok visibility chosen; the caption is too long for a Telegram media caption.
      targets: [{ accountId: w.tiktok.id, options: {} }, { accountId: w.telegram.id, options: {} }],
      schedule: { mode: "now" },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid");
    expect(result.issues?.[w.tiktok.id].map((i) => i.code)).toEqual(["privacy_required"]);
    expect(result.issues?.[w.telegram.id].map((i) => i.code)).toEqual(["caption_too_long"]);
    expect(await db.select().from(schema.posts).where(eq(schema.posts.workspaceId, w.workspaceId))).toEqual([]);
  });

  it("saves the same unfinished post as a draft", async () => {
    const result = await savePost(db, w.ctx, {
      caption: "",
      mediaIds: [],
      targets: [{ accountId: w.tiktok.id, options: {} }],
      schedule: { mode: "draft" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const post = await getPost(db, w.workspaceId, result.postId);
    expect(post?.status).toBe("draft");
    expect(post?.scheduledAt).toBeNull();
  });

  it("rejects times in the past, missing targets and foreign accounts", async () => {
    const now = new Date("2026-12-07T06:00:00Z");
    const base = { caption: "hi", mediaIds: [w.media.id], targets: w.targets };
    const past = await savePost(db, w.ctx, { ...base, schedule: { mode: "at", at: new Date("2026-12-07T05:00:00Z") } }, now);
    expect(past).toMatchObject({ ok: false, error: "time_in_past" });

    const none = await savePost(db, w.ctx, { ...base, targets: [], schedule: { mode: "now" } }, now);
    expect(none).toMatchObject({ ok: false, error: "no_targets" });

    const other = await setup();
    const foreign = await savePost(db, w.ctx, { ...base, targets: [{ accountId: other.telegram.id, options: {} }], schedule: { mode: "now" } }, now);
    expect(foreign).toMatchObject({ ok: false, error: "account_unavailable" });

    const foreignMedia = await savePost(db, w.ctx, { ...base, mediaIds: [other.media.id], schedule: { mode: "now" } }, now);
    expect(foreignMedia).toMatchObject({ ok: false, error: "media_unavailable" });
  });

  it("reports when the queue has no slot to offer", async () => {
    await db.delete(schema.queueSlots).where(eq(schema.queueSlots.workspaceId, w.workspaceId));
    const result = await savePost(db, w.ctx, { caption: "hi", mediaIds: [w.media.id], targets: w.targets, schedule: { mode: "queue" } });
    expect(result).toMatchObject({ ok: false, error: "no_free_slot" });
  });

  it("edits, moves and cancels a scheduled post", async () => {
    const now = new Date("2026-12-07T06:00:00Z");
    const at = new Date("2026-12-08T06:00:00Z");
    const created = await savePost(db, w.ctx, { caption: "v1", mediaIds: [w.media.id], targets: w.targets, schedule: { mode: "at", at } }, now);
    if (!created.ok) throw new Error("expected ok");

    // Editing drops Telegram and changes the text.
    const edited = await savePost(
      db,
      w.ctx,
      { postId: created.postId, caption: "v2", mediaIds: [w.media.id], targets: [w.targets[0]], schedule: { mode: "at", at } },
      now,
    );
    expect(edited.ok).toBe(true);
    let post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.caption).toBe("v2");
    expect(post?.targets).toHaveLength(1);

    const later = new Date("2026-12-09T10:00:00Z");
    expect(await reschedulePost(db, w.workspaceId, created.postId, later, now)).toBe("ok");
    post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.scheduledAt?.toISOString()).toBe(later.toISOString());

    expect(await cancelPost(db, w.workspaceId, created.postId)).toBe(1);
    post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.status).toBe("canceled");

    // Another workspace cannot touch it.
    const other = await setup();
    expect(await deletePost(db, other.workspaceId, created.postId)).toBe("not_found");
    expect(await deletePost(db, w.workspaceId, created.postId)).toBe("deleted");
  });

  it("lists posts by the time they go out, whatever order they were written in", async () => {
    const now = new Date("2026-12-07T06:00:00Z");
    const base = { mediaIds: [w.media.id], targets: w.targets };
    const at = (iso: string) => ({ mode: "at" as const, at: new Date(iso) });
    // Written out of order on purpose: the list must follow the clock, not the order of saving.
    await savePost(db, w.ctx, { ...base, caption: "wednesday", schedule: at("2026-12-09T06:00:00Z") }, now);
    await savePost(db, w.ctx, { ...base, caption: "tuesday", schedule: at("2026-12-08T06:00:00Z") }, now);
    await savePost(db, w.ctx, { ...base, caption: "thursday", schedule: at("2026-12-10T06:00:00Z") }, now);

    const captions = async (order: "schedule" | "recent") =>
      (await listPosts(db, w.workspaceId, { order })).map((post) => post.caption);
    expect(await captions("schedule")).toEqual(["tuesday", "wednesday", "thursday"]);
    expect(await captions("recent")).toEqual(["thursday", "wednesday", "tuesday"]);

    // A window keeps only what is scheduled inside it.
    const tuesdayOnly = await listPosts(db, w.workspaceId, {
      from: new Date("2026-12-08T00:00:00Z"),
      to: new Date("2026-12-09T00:00:00Z"),
    });
    expect(tuesdayOnly.map((post) => post.caption)).toEqual(["tuesday"]);
  });
});

describe("the worker", () => {
  let w: World;
  beforeEach(async () => {
    // Earlier tests leave scheduled posts behind; this suite counts what a tick does.
    await db.delete(schema.posts);
    w = await setup();
  });

  it("publishes nothing early, then everything that is due", async () => {
    const at = new Date("2026-12-07T08:30:00Z");
    const created = await savePost(
      db,
      w.ctx,
      { caption: "hello", mediaIds: [w.media.id], targets: w.targets, schedule: { mode: "at", at } },
      new Date("2026-12-07T06:00:00Z"),
    );
    if (!created.ok) throw new Error("expected ok");

    const early = await runTick(db, { now: clockFrom(new Date("2026-12-07T08:29:00Z")), budgetMs: 2_000, publishOnly: true });
    expect(early.published).toBe(0);
    expect(await statuses(created.postId)).toEqual({ [w.tiktok.id]: "scheduled", [w.telegram.id]: "scheduled" });

    // Telegram confirms at once. TikTok first reports "processing" and is polled again within the same tick.
    const report = await runTick(db, { now: clockFrom(new Date("2026-12-07T08:30:05Z")), budgetMs: 8_000, publishOnly: true });
    expect(report.published).toBe(2);
    expect(report.processing).toBe(1);
    expect(await statuses(created.postId)).toEqual({ [w.tiktok.id]: "published", [w.telegram.id]: "published" });

    const post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.status).toBe("published");
    expect(post?.targets.every((t) => t.publishedAt !== null && t.attempts === 1)).toBe(true);

    const codes = (await listPostEvents(db, created.postId)).map((e) => e.code);
    expect(codes.filter((c) => c === "published")).toHaveLength(2);
    expect(codes).toContain("processing");

    // Already published: a later tick has nothing to do and must not post again.
    const again = await runTick(db, { now: clockFrom(new Date("2026-12-07T09:00:00Z")), budgetMs: 1_000, publishOnly: true });
    expect(again.published + again.processing + again.failed).toBe(0);
  });

  it("marks a rejected post failed and lets a person retry it", async () => {
    const created = await savePost(db, w.ctx, {
      caption: "nope #fail",
      mediaIds: [w.media.id],
      targets: [w.targets[1]],
      schedule: { mode: "now" },
    });
    if (!created.ok) throw new Error("expected ok");

    const report = await runTick(db, { budgetMs: 2_000, publishOnly: true });
    expect(report.failed).toBe(1);
    let post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.status).toBe("failed");
    expect(post?.targets[0]).toMatchObject({ status: "failed", errorCode: "sandbox_rejected" });

    expect(await retryTarget(db, w.workspaceId, post!.targets[0].id)).toBe(true);
    post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.targets[0]).toMatchObject({ status: "scheduled", attempts: 0, errorCode: null });
    expect(post?.status).toBe("scheduled");

    // A stranger's workspace cannot retry it.
    const other = await setup();
    expect(await retryTarget(db, other.workspaceId, post!.targets[0].id)).toBe(false);
  });

  it("retries a temporary failure after a pause instead of giving up", async () => {
    const start = new Date("2026-12-07T08:00:00Z");
    const created = await savePost(
      db,
      w.ctx,
      { caption: "wobbly #flaky", mediaIds: [w.media.id], targets: [w.targets[1]], schedule: { mode: "now" } },
      start,
    );
    if (!created.ok) throw new Error("expected ok");

    const first = await runTick(db, { now: clockFrom(start), budgetMs: 2_000, publishOnly: true });
    expect(first.retried).toBe(1);
    const [target] = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, created.postId));
    expect(target.status).toBe("scheduled");
    expect(target.attempts).toBe(1);
    // First retry waits a minute.
    expect(target.nextAttemptAt!.getTime() - start.getTime()).toBeGreaterThanOrEqual(59_000);

    const tooSoon = await runTick(db, { now: clockFrom(new Date(start.getTime() + 30_000)), budgetMs: 1_000, publishOnly: true });
    expect(tooSoon.published).toBe(0);

    const later = await runTick(db, { now: clockFrom(new Date(start.getTime() + 120_000)), budgetMs: 2_000, publishOnly: true });
    expect(later.published).toBe(1);
    expect((await getPost(db, w.workspaceId, created.postId))?.targets[0].attempts).toBe(2);
  });

  it("reports a partial result when one network fails and another succeeds", async () => {
    const created = await savePost(db, w.ctx, {
      caption: "mixed",
      mediaIds: [w.media.id],
      targets: [w.targets[0], { ...w.targets[1], captionOverride: "only here #fail" }],
      schedule: { mode: "now" },
    });
    if (!created.ok) throw new Error("expected ok");
    await runTick(db, { budgetMs: 8_000, publishOnly: true });
    const post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.status).toBe("partial");
    expect(await statuses(created.postId)).toEqual({ [w.tiktok.id]: "published", [w.telegram.id]: "failed" });
  });

  it("never hands the same target to two workers", async () => {
    for (let i = 0; i < 6; i++) {
      await savePost(db, w.ctx, { caption: `p${i}`, mediaIds: [w.media.id], targets: [w.targets[1]], schedule: { mode: "now" } });
    }
    const now = new Date(Date.now() + 1000);
    const [a, b] = await Promise.all([
      claimDueTargets(db, { workerId: "a", limit: 4, now }),
      claimDueTargets(db, { workerId: "b", limit: 4, now }),
    ]);
    expect(a.length + b.length).toBe(6);
    expect(new Set([...a, ...b]).size).toBe(6);
    // Claimed targets are locked and not offered again.
    expect(await claimDueTargets(db, { workerId: "c", limit: 10, now })).toEqual([]);
  });

  it("fails a target whose worker died mid-publish rather than posting twice", async () => {
    const created = await savePost(db, w.ctx, { caption: "lost", mediaIds: [w.media.id], targets: [w.targets[1]], schedule: { mode: "now" } });
    if (!created.ok) throw new Error("expected ok");
    const now = new Date(Date.now() + 1000);
    await claimDueTargets(db, { workerId: "dead", limit: 1, now });

    // The lock lasts ten minutes; nothing happens before it runs out.
    expect(await failInterrupted(db, new Date(now.getTime() + 60_000))).toBe(0);
    expect(await failInterrupted(db, new Date(now.getTime() + 11 * 60_000))).toBe(1);

    const post = await getPost(db, w.workspaceId, created.postId);
    expect(post?.targets[0]).toMatchObject({ status: "failed", errorCode: "interrupted" });
    const tick = await runTick(db, { now: clockFrom(new Date(now.getTime() + 12 * 60_000)), budgetMs: 1_000, publishOnly: true });
    expect(tick.published).toBe(0);
  });

  it("does not publish to an account that was disconnected in the meantime", async () => {
    const created = await savePost(db, w.ctx, { caption: "x", mediaIds: [w.media.id], targets: [w.targets[1]], schedule: { mode: "now" } });
    if (!created.ok) throw new Error("expected ok");
    await db.update(schema.socialAccounts).set({ status: "needs_reauth" }).where(eq(schema.socialAccounts.id, w.telegram.id));
    const report = await runTick(db, { budgetMs: 2_000, publishOnly: true });
    expect(report.failed).toBe(1);
    expect((await getPost(db, w.workspaceId, created.postId))?.targets[0].errorCode).toBe("account_unavailable");
  });
});

describe("periodic jobs", () => {
  it("run at most once per interval however often the tick fires", async () => {
    const now = new Date("2026-12-07T08:00:00Z");
    await db.execute(sql`delete from ${schema.jobState}`);
    expect(await tryStartJob(db, "demo", 300_000, now)).toBe(true);
    expect(await tryStartJob(db, "demo", 300_000, new Date(now.getTime() + 60_000))).toBe(false);
    expect(await tryStartJob(db, "demo", 300_000, new Date(now.getTime() + 301_000))).toBe(true);
    expect(await tryStartJob(db, "other", 300_000, now)).toBe(true);
  });
});
