import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { setEncryptionKeyForTesting } from "@/lib/crypto";
import { instagram } from "@/lib/providers/instagram";
import { normalizeChatTarget, parseTelegramUpdate, telegram, telegramPostUrl } from "@/lib/providers/telegram";
import { chunkRange, planChunks, tiktok } from "@/lib/providers/tiktok";
import { ProviderError, type PublishContext, type PublishMedia, type PublishResult } from "@/lib/providers/types";
import { youtube } from "@/lib/providers/youtube";
import { fakeFetch, zeroReader } from "./helpers/fetch";

const MIB = 1024 * 1024;

beforeAll(() => {
  setEncryptionKeyForTesting(randomBytes(32));
  process.env.TIKTOK_CLIENT_KEY = "ck";
  process.env.TIKTOK_CLIENT_SECRET = "cs";
  process.env.INSTAGRAM_APP_ID = "1234";
  process.env.INSTAGRAM_APP_SECRET = "ig-secret";
  process.env.GOOGLE_CLIENT_ID = "gid";
  process.env.GOOGLE_CLIENT_SECRET = "gsecret";
});

function video(sizeBytes: number, reads?: { start: number; end: number }[], extra: Partial<PublishMedia> = {}): PublishMedia {
  return {
    kind: "video",
    mime: "video/mp4",
    sizeBytes,
    durationMs: 20_000,
    width: 1080,
    height: 1920,
    fileName: "clip.mp4",
    url: async () => "https://files.example/clip.mp4",
    read: zeroReader(reads),
    ...extra,
  };
}

function ctx(overrides: Partial<PublishContext>): PublishContext {
  return {
    account: { id: "acc", provider: "tiktok", externalId: "ext", username: "creator", meta: {} },
    tokens: { accessToken: "token" },
    fetch: fetch,
    caption: "Caption #tag",
    options: {},
    media: [],
    state: null,
    attempt: 1,
    deadline: Date.now() + 60_000,
    ...overrides,
  };
}

async function expectProviderError(promise: Promise<unknown>, match: Partial<ProviderError>) {
  const error = await promise.then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).toMatchObject(match);
}

/* ─────────────────────────────────── TikTok ─────────────────────────────────── */

describe("TikTok chunk planning", () => {
  it("uploads small files whole", () => {
    expect(planChunks(3 * MIB)).toEqual({ chunkSize: 3 * MIB, totalChunks: 1 });
    expect(planChunks(19 * MIB)).toEqual({ chunkSize: 19 * MIB, totalChunks: 1 });
  });

  it("matches the example in TikTok's documentation", () => {
    // video_size 50000123 with chunk_size 10000000 → total_chunk_count 5 (rounded down).
    const plan = planChunks(50_000_123, 10_000_000);
    expect(plan).toEqual({ chunkSize: 10_000_000, totalChunks: 5 });
    expect(chunkRange(plan, 50_000_123, 0)).toEqual({ start: 0, end: 9_999_999 });
    // The last chunk absorbs the remainder.
    expect(chunkRange(plan, 50_000_123, 4)).toEqual({ start: 40_000_000, end: 50_000_122 });
  });

  it("keeps every chunk inside TikTok's 5–64 MB window (128 MB for the last)", () => {
    for (const size of [20 * MIB, 25 * MIB + 7, 64 * MIB + 1, 999 * MIB + 13, 4 * 1024 * MIB]) {
      const plan = planChunks(size);
      expect(plan.totalChunks).toBeGreaterThanOrEqual(1);
      expect(plan.totalChunks).toBeLessThanOrEqual(1000);
      let covered = 0;
      for (let i = 0; i < plan.totalChunks; i++) {
        const { start, end } = chunkRange(plan, size, i);
        expect(start).toBe(covered);
        const length = end - start + 1;
        const last = i === plan.totalChunks - 1;
        expect(length).toBeGreaterThanOrEqual(5 * MIB);
        expect(length).toBeLessThanOrEqual(last ? 128 * MIB : 64 * MIB);
        covered = end + 1;
      }
      expect(covered).toBe(size);
    }
  });
});

const CREATOR = {
  data: {
    creator_username: "creator",
    creator_nickname: "Creator",
    privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
    comment_disabled: false,
    duet_disabled: true,
    stitch_disabled: false,
    max_video_post_duration_sec: 300,
  },
  error: { code: "ok", message: "", log_id: "1" },
};

describe("TikTok publishing", () => {
  it("initialises, uploads in chunks and polls until the post is live", async () => {
    const size = 25 * MIB;
    const reads: { start: number; end: number }[] = [];
    let statusCalls = 0;
    const net = fakeFetch([
      { match: "/creator_info/query/", reply: { json: CREATOR } },
      {
        match: "/video/init/",
        reply: { json: { data: { publish_id: "p1", upload_url: "https://upload.example/u1" }, error: { code: "ok" } } },
      },
      { method: "PUT", match: "upload.example/u1", reply: (call) => ({ status: call.headers["content-range"].startsWith("bytes 0-") ? 206 : 201 }) },
      {
        match: "/status/fetch/",
        reply: () =>
          ++statusCalls === 1
            ? { json: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } } }
            : { json: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["7400000000000000001"] }, error: { code: "ok" } } },
      },
    ]);

    const base = ctx({
      fetch: net.fetch,
      media: [video(size, reads)],
      options: { privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, allowDuet: true },
    });

    // 1st call: init + both chunks, then wait for processing.
    let result = await tiktok.publish(base);
    expect(result.status).toBe("processing");
    const init = net.calls.find((c) => c.url.includes("/video/init/"))!;
    expect(init.headers.authorization).toBe("Bearer token");
    expect(init.body).toEqual({
      post_info: {
        title: "Caption #tag",
        privacy_level: "PUBLIC_TO_EVERYONE",
        disable_comment: false,
        // The creator has duets switched off account-wide, so the request must not enable them.
        disable_duet: true,
        disable_stitch: true,
        brand_content_toggle: false,
        brand_organic_toggle: false,
        is_aigc: false,
      },
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: 10 * MIB, total_chunk_count: 2 },
    });
    const puts = net.calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.headers["content-range"])).toEqual([
      `bytes 0-${10 * MIB - 1}/${size}`,
      `bytes ${10 * MIB}-${size - 1}/${size}`,
    ]);
    expect(puts.map((c) => c.headers["content-length"])).toEqual([String(10 * MIB), String(15 * MIB)]);
    expect(puts[0].headers["content-type"]).toBe("video/mp4");
    expect(reads).toEqual([{ start: 0, end: 10 * MIB - 1 }, { start: 10 * MIB, end: size - 1 }]);

    // 2nd call: still processing. 3rd: published.
    const state = (r: PublishResult) => (r.status === "processing" ? r.state : null);
    result = await tiktok.publish({ ...base, state: state(result) });
    expect(result.status).toBe("processing");
    result = await tiktok.publish({ ...base, state: state(result) });
    expect(result).toEqual({
      status: "published",
      externalId: "7400000000000000001",
      url: "https://www.tiktok.com/@creator/video/7400000000000000001",
    });
  });

  it("stops at the time budget and resumes the upload where it left off", async () => {
    const size = 35 * MIB; // three chunks: 10 + 10 + 15
    const net = fakeFetch([
      { match: "/creator_info/query/", reply: { json: CREATOR } },
      { match: "/video/init/", reply: { json: { data: { publish_id: "p2", upload_url: "https://upload.example/u2" }, error: { code: "ok" } } } },
      { method: "PUT", match: "upload.example/u2", reply: (call) => ({ status: call.headers["content-range"].endsWith(`${size - 1}/${size}`) ? 201 : 206 }) },
    ]);
    const base = ctx({ fetch: net.fetch, media: [video(size)], options: { privacyLevel: "SELF_ONLY" } });

    // No time at all: init happens, no chunk is sent.
    const first = await tiktok.publish({ ...base, deadline: Date.now() - 1 });
    expect(first).toMatchObject({ status: "processing", state: { phase: "upload", nextChunk: 0 }, pollAfterSeconds: 1 });
    expect(net.calls.filter((c) => c.method === "PUT")).toHaveLength(0);

    const second = await tiktok.publish({ ...base, state: first.status === "processing" ? first.state : null });
    expect(second).toMatchObject({ status: "processing", state: { phase: "status", publishId: "p2" } });
    expect(net.calls.filter((c) => c.method === "PUT")).toHaveLength(3);
    // The upload was not initialised a second time.
    expect(net.calls.filter((c) => c.url.includes("/video/init/"))).toHaveLength(1);
  });

  it("starts over when TikTok lost track of the upload", async () => {
    const size = 6 * MIB;
    let inits = 0;
    const net = fakeFetch([
      { match: "/creator_info/query/", reply: { json: CREATOR } },
      { match: "/video/init/", reply: () => ({ json: { data: { publish_id: `p${++inits}`, upload_url: `https://upload.example/u${inits}` }, error: { code: "ok" } } }) },
      { method: "PUT", match: "upload.example/u1", reply: { status: 416 } },
      { method: "PUT", match: "upload.example/u2", reply: { status: 201 } },
    ]);
    const result = await tiktok.publish(ctx({ fetch: net.fetch, media: [video(size)], options: { privacyLevel: "SELF_ONLY" } }));
    expect(result).toMatchObject({ status: "processing", state: { phase: "status", publishId: "p2", restarts: 1 } });
  });

  it("refuses a visibility the creator no longer offers, before uploading anything", async () => {
    const net = fakeFetch([{ match: "/creator_info/query/", reply: { json: CREATOR } }]);
    await expectProviderError(
      tiktok.publish(ctx({ fetch: net.fetch, media: [video(6 * MIB)], options: { privacyLevel: "MUTUAL_FOLLOW_FRIENDS" } })),
      { code: "tiktok_privacy_level_option_mismatch", retryable: false },
    );
    expect(net.calls).toHaveLength(1);
  });

  it("explains the unaudited-app restriction and treats rate limits as temporary", async () => {
    const unaudited = fakeFetch([
      { match: "/creator_info/query/", reply: { json: CREATOR } },
      { match: "/video/init/", reply: { status: 403, json: { error: { code: "unaudited_client_can_only_post_to_private_accounts", message: "x" } } } },
    ]);
    await expectProviderError(
      tiktok.publish(ctx({ fetch: unaudited.fetch, media: [video(6 * MIB)], options: { privacyLevel: "SELF_ONLY" } })),
      { code: "tiktok_unaudited_client_can_only_post_to_private_accounts", retryable: false, reauth: false },
    );

    const limited = fakeFetch([{ match: "/creator_info/query/", reply: { status: 429, json: { error: { code: "rate_limit_exceeded" } } } }]);
    await expectProviderError(
      tiktok.publish(ctx({ fetch: limited.fetch, media: [video(6 * MIB)], options: { privacyLevel: "SELF_ONLY" } })),
      { code: "rate_limited", retryable: true },
    );

    const expired = fakeFetch([{ match: "/creator_info/query/", reply: { status: 401, json: { error: { code: "access_token_invalid" } } } }]);
    await expectProviderError(
      tiktok.publish(ctx({ fetch: expired.fetch, media: [video(6 * MIB)], options: { privacyLevel: "SELF_ONLY" } })),
      { reauth: true, retryable: false },
    );
  });

  it("reports TikTok's own failure reason", async () => {
    const net = fakeFetch([
      { match: "/status/fetch/", reply: { json: { data: { status: "FAILED", fail_reason: "frame_rate_check_failed" }, error: { code: "ok" } } } },
    ]);
    await expectProviderError(
      tiktok.publish(ctx({ fetch: net.fetch, media: [video(6 * MIB)], state: { phase: "status", publishId: "p", startedAt: Date.now(), restarts: 0 } })),
      { code: "tiktok_frame_rate_check_failed" },
    );
  });
});

describe("TikTok tokens", () => {
  it("keeps the rotated refresh token", async () => {
    const net = fakeFetch([
      { match: "/v2/oauth/token/", reply: { json: { access_token: "new", expires_in: 86400, refresh_token: "r2", refresh_expires_in: 31536000 } } },
    ]);
    const fresh = await tiktok.refresh!({ accessToken: "old", refreshToken: "r1", accessExpiresAt: Date.now() + 60_000 }, net.fetch);
    expect(fresh).toMatchObject({ accessToken: "new", refreshToken: "r2" });
    expect(net.calls[0].body).toEqual({ client_key: "ck", client_secret: "cs", grant_type: "refresh_token", refresh_token: "r1" });
    expect(net.calls[0].headers["content-type"]).toContain("application/x-www-form-urlencoded");
  });

  it("leaves a token alone while it is still good", async () => {
    const net = fakeFetch([]);
    expect(await tiktok.refresh!({ accessToken: "ok", refreshToken: "r", accessExpiresAt: Date.now() + 3_600_000 }, net.fetch)).toBeNull();
  });

  it("asks for a reconnect when the grant is gone", async () => {
    const net = fakeFetch([{ match: "/v2/oauth/token/", reply: { status: 400, json: { error: "invalid_grant", error_description: "expired" } } }]);
    await expectProviderError(tiktok.refresh!({ accessToken: "old", refreshToken: "dead", accessExpiresAt: 0 }, net.fetch), { reauth: true });
  });
});

/* ────────────────────────────────── YouTube ────────────────────────────────── */

describe("YouTube publishing", () => {
  it("opens a resumable session and uploads in 8 MiB chunks", async () => {
    const size = 20 * MIB;
    const net = fakeFetch([
      { method: "POST", match: "upload/youtube/v3/videos", reply: { status: 200, json: {}, headers: { location: "https://upload.example/session-1" } } },
      {
        method: "PUT",
        match: "upload.example/session-1",
        reply: (call) => {
          const [, end] = /bytes (\d+)-(\d+)\//.exec(call.headers["content-range"])!.slice(1).map(Number);
          return end === size - 1 ? { status: 201, json: { id: "vid123" } } : { status: 308, headers: { range: `bytes=0-${end}` } };
        },
      },
    ]);

    const result = await youtube.publish(
      ctx({
        account: { id: "a", provider: "youtube", externalId: "UC1", username: "chan", meta: {} },
        fetch: net.fetch,
        caption: "Мой первый шортс\nОписание ниже",
        options: { privacy: "unlisted", madeForKids: false, tags: ["a", "b"] },
        media: [video(size)],
      }),
    );
    expect(result).toEqual({ status: "published", externalId: "vid123", url: "https://www.youtube.com/watch?v=vid123" });

    const open = net.calls[0];
    expect(open.url).toContain("uploadType=resumable");
    expect(open.url).toContain("part=snippet%2Cstatus");
    expect(open.headers["x-upload-content-length"]).toBe(String(size));
    expect(open.headers["x-upload-content-type"]).toBe("video/mp4");
    expect(open.body).toEqual({
      // With no explicit title, the first line of the caption is used.
      snippet: { title: "Мой первый шортс", description: "Мой первый шортс\nОписание ниже", tags: ["a", "b"], categoryId: "22" },
      status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
    });
    expect(net.calls.filter((c) => c.method === "PUT").map((c) => c.headers["content-range"])).toEqual([
      `bytes 0-${8 * MIB - 1}/${size}`,
      `bytes ${8 * MIB}-${16 * MIB - 1}/${size}`,
      `bytes ${16 * MIB}-${size - 1}/${size}`,
    ]);
  });

  it("asks the session for its progress before resuming", async () => {
    const size = 20 * MIB;
    const net = fakeFetch([
      {
        method: "PUT",
        match: "upload.example/session-2",
        reply: (call) => {
          const range = call.headers["content-range"];
          // YouTube stored a little less than we thought we had sent.
          if (range === `bytes */${size}`) return { status: 308, headers: { range: `bytes=0-${6 * MIB - 1}` } };
          return { status: 201, json: { id: "vid9" } };
        },
      },
    ]);
    const result = await youtube.publish(
      ctx({
        fetch: net.fetch,
        media: [video(size)],
        options: { title: "T" },
        state: { phase: "upload", sessionUri: "https://upload.example/session-2", offset: 8 * MIB, size, startedAt: Date.now(), restarts: 0 },
      }),
    );
    expect(result.status).toBe("published");
    const ranges = net.calls.map((c) => c.headers["content-range"]);
    expect(ranges[0]).toBe(`bytes */${size}`);
    // Continues from YouTube's count (6 MiB), not from ours (8 MiB).
    expect(ranges[1]).toBe(`bytes ${6 * MIB}-${14 * MIB - 1}/${size}`);
  });

  it("opens a fresh session when the old one has expired", async () => {
    const size = 2 * MIB;
    const net = fakeFetch([
      { method: "PUT", match: "upload.example/old", reply: { status: 404, json: {} } },
      { method: "POST", match: "upload/youtube/v3/videos", reply: { json: {}, headers: { location: "https://upload.example/new" } } },
      { method: "PUT", match: "upload.example/new", reply: { status: 200, json: { id: "vidNew" } } },
    ]);
    const result = await youtube.publish(
      ctx({
        fetch: net.fetch,
        media: [video(size)],
        options: { title: "T" },
        state: { phase: "upload", sessionUri: "https://upload.example/old", offset: 0, size, startedAt: Date.now(), restarts: 0 },
      }),
    );
    expect(result).toMatchObject({ status: "published", externalId: "vidNew" });
  });

  it("turns a spent quota into a clear, non-retried failure", async () => {
    const net = fakeFetch([
      { method: "POST", match: "upload/youtube/v3/videos", reply: { status: 403, json: { error: { code: 403, message: "quota", errors: [{ reason: "quotaExceeded" }] } } } },
    ]);
    await expectProviderError(youtube.publish(ctx({ fetch: net.fetch, media: [video(MIB)], options: { title: "T" } })), {
      code: "youtube_quotaExceeded",
      retryable: false,
    });
  });
});

/* ───────────────────────────────── Instagram ───────────────────────────────── */

describe("Instagram publishing", () => {
  const account = { id: "a", provider: "instagram" as const, externalId: "1784", username: "brand", meta: {} };

  it("creates a reel container, waits for it and publishes it", async () => {
    let checks = 0;
    const net = fakeFetch([
      { method: "POST", match: "/1784/media_publish", reply: { json: { id: "media-1" } } },
      { method: "POST", match: "/1784/media", reply: { json: { id: "container-1" } } },
      { method: "GET", match: "/container-1", reply: () => ({ json: { status_code: ++checks === 1 ? "IN_PROGRESS" : "FINISHED" } }) },
      { method: "GET", match: "/media-1", reply: { json: { permalink: "https://www.instagram.com/reel/abc/" } } },
    ]);
    const base = ctx({ account, fetch: net.fetch, media: [video(5 * MIB)], options: { format: "reel", shareToFeed: false } });

    let result = await instagram.publish(base);
    expect(result).toMatchObject({ status: "processing", state: { phase: "container", containerId: "container-1" } });
    expect(net.calls[0].url).toContain("graph.instagram.com/v26.0/1784/media");
    expect(net.calls[0].body).toEqual({
      media_type: "REELS",
      video_url: "https://files.example/clip.mp4",
      caption: "Caption #tag",
      share_to_feed: false,
    });

    const next = (r: PublishResult) => ({ ...base, state: r.status === "processing" ? r.state : null });
    result = await instagram.publish(next(result));
    expect(result.status).toBe("processing");
    result = await instagram.publish(next(result));
    expect(result).toEqual({ status: "published", externalId: "media-1", url: "https://www.instagram.com/reel/abc/" });
    expect(net.calls.find((c) => c.url.includes("media_publish"))!.body).toEqual({ creation_id: "container-1" });
  });

  it("publishes a photo in one go and sends stories without a caption", async () => {
    const net = fakeFetch([
      { method: "POST", match: "/1784/media_publish", reply: { json: { id: "m2" } } },
      { method: "POST", match: "/1784/media", reply: { json: { id: "c2" } } },
      { method: "GET", match: "/c2", reply: { json: { status_code: "FINISHED" } } },
      { method: "GET", match: "/m2", reply: { json: { permalink: "https://www.instagram.com/p/x/" } } },
    ]);
    const photo: PublishMedia = { ...video(MIB), kind: "image", mime: "image/jpeg", url: async () => "https://files.example/p.jpg" };
    const result = await instagram.publish(ctx({ account, fetch: net.fetch, media: [photo], options: { format: "post" } }));
    expect(result).toMatchObject({ status: "published", externalId: "m2" });
    expect(net.calls[0].body).toEqual({ image_url: "https://files.example/p.jpg", caption: "Caption #tag" });

    const story = fakeFetch([{ method: "POST", match: "/1784/media", reply: { json: { id: "c3" } } }]);
    await instagram.publish(ctx({ account, fetch: story.fetch, media: [video(MIB)], options: { format: "story" } }));
    expect(story.calls[0].body).toEqual({ media_type: "STORIES", video_url: "https://files.example/clip.mp4" });
  });

  it("recovers the post when the publish answer was lost", async () => {
    const net = fakeFetch([
      { method: "GET", match: "/c9", reply: { json: { status_code: "PUBLISHED" } } },
      { method: "GET", match: "/1784/media", reply: { json: { data: [{ id: "m9", permalink: "https://www.instagram.com/reel/9/" }] } } },
    ]);
    const result = await instagram.publish(
      ctx({ account, fetch: net.fetch, media: [video(MIB)], state: { phase: "container", containerId: "c9", startedAt: Date.now() } }),
    );
    expect(result).toEqual({ status: "published", externalId: "m9", url: "https://www.instagram.com/reel/9/" });
  });

  it("maps Graph API errors", async () => {
    const expired = fakeFetch([{ match: "/1784/media", reply: { status: 400, json: { error: { code: 190, message: "expired" } } } }]);
    await expectProviderError(instagram.publish(ctx({ account, fetch: expired.fetch, media: [video(MIB)] })), { reauth: true });

    const limit = fakeFetch([{ match: "/1784/media", reply: { status: 400, json: { error: { code: 9, error_subcode: 2207042, message: "limit" } } } }]);
    await expectProviderError(instagram.publish(ctx({ account, fetch: limit.fetch, media: [video(MIB)] })), {
      code: "instagram_publish_limit",
      retryable: false,
    });

    const busy = fakeFetch([{ match: "/1784/media", reply: { status: 400, json: { error: { code: 4, message: "too many calls" } } } }]);
    await expectProviderError(instagram.publish(ctx({ account, fetch: busy.fetch, media: [video(MIB)] })), { code: "rate_limited", retryable: true });

    const failed = fakeFetch([{ method: "GET", match: "/c1", reply: { json: { status_code: "ERROR", status: "Error: unsupported codec" } } }]);
    await expectProviderError(
      instagram.publish(ctx({ account, fetch: failed.fetch, media: [video(MIB)], state: { phase: "container", containerId: "c1", startedAt: Date.now() } })),
      { code: "instagram_container_error", message: "Error: unsupported codec" },
    );
  });
});

describe("Instagram tokens", () => {
  const DAY = 86_400_000;

  it("renews only in the last two weeks, and never a token younger than a day", async () => {
    const net = fakeFetch([{ match: "/refresh_access_token", reply: { json: { access_token: "renewed", expires_in: 5_184_000 } } }]);
    const now = Date.now();

    expect(await instagram.refresh!({ accessToken: "t", accessExpiresAt: now + 40 * DAY, issuedAt: now - 20 * DAY }, net.fetch)).toBeNull();
    expect(await instagram.refresh!({ accessToken: "t", accessExpiresAt: now + 5 * DAY, issuedAt: now - 3_600_000 }, net.fetch)).toBeNull();
    expect(net.calls).toHaveLength(0);

    const fresh = await instagram.refresh!({ accessToken: "t", accessExpiresAt: now + 5 * DAY, issuedAt: now - 55 * DAY }, net.fetch);
    expect(fresh?.accessToken).toBe("renewed");
    expect(net.calls[0].url).toContain("grant_type=ig_refresh_token");
  });

  it("asks for a reconnect once the token has expired", async () => {
    await expectProviderError(instagram.refresh!({ accessToken: "t", accessExpiresAt: Date.now() - 1000, issuedAt: 0 }, fakeFetch([]).fetch), {
      reauth: true,
    });
  });

  it("completes the login: short token, long-lived token, profile", async () => {
    const net = fakeFetch([
      { method: "POST", match: "api.instagram.com/oauth/access_token", reply: { json: { data: [{ access_token: "short", user_id: "1784", permissions: "instagram_business_basic,instagram_business_content_publish" }] } } },
      { method: "GET", match: "graph.instagram.com/access_token", reply: { json: { access_token: "long", token_type: "bearer", expires_in: 5_183_944 } } },
      { method: "GET", match: "/me", reply: { json: { user_id: "1784", username: "brand", name: "Brand", account_type: "BUSINESS", profile_picture_url: "https://cdn.example/p.jpg" } } },
    ]);
    if (instagram.connect.kind !== "oauth") throw new Error("expected oauth");
    const connected = await instagram.connect.exchangeCode({ code: "abc#_", redirectUri: "https://app.example/cb", fetch: net.fetch });
    expect(net.calls[0].body).toMatchObject({ client_id: "1234", grant_type: "authorization_code", code: "abc", redirect_uri: "https://app.example/cb" });
    expect(connected.tokens.accessToken).toBe("long");
    expect(connected.profile).toMatchObject({ externalId: "1784", username: "brand", displayName: "Brand", scopes: ["instagram_business_basic", "instagram_business_content_publish"] });
  });
});

/* ───────────────────────────────── Telegram ───────────────────────────────── */

describe("Telegram", () => {
  const account = { id: "a", provider: "telegram" as const, externalId: "-1001234567890", username: "mychannel", meta: {} };
  const tokens = { accessToken: "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef12345" };

  it("understands every way of naming a channel", () => {
    expect(normalizeChatTarget("@my_channel")).toBe("@my_channel");
    expect(normalizeChatTarget("my_channel")).toBe("@my_channel");
    expect(normalizeChatTarget("https://t.me/my_channel")).toBe("@my_channel");
    expect(normalizeChatTarget("t.me/my_channel/")).toBe("@my_channel");
    expect(normalizeChatTarget("-1001234567890")).toBe(-1001234567890);
    expect(normalizeChatTarget("https://t.me/+AbCdEf")).toBeNull();
    expect(normalizeChatTarget("")).toBeNull();
  });

  it("builds links for public and private channels", () => {
    expect(telegramPostUrl("-1001234567890", "mychannel", 42)).toBe("https://t.me/mychannel/42");
    expect(telegramPostUrl("-1001234567890", null, 42)).toBe("https://t.me/c/1234567890/42");
  });

  it("sends a small video by URL", async () => {
    const net = fakeFetch([{ match: "/sendVideo", reply: { json: { ok: true, result: { message_id: 77 } } } }]);
    const result = await telegram.publish(ctx({ account, tokens, fetch: net.fetch, media: [video(5 * MIB)], options: { silent: true } }));
    expect(result).toEqual({ status: "published", externalId: "77", url: "https://t.me/mychannel/77" });
    expect(net.calls[0].url).toBe(`https://api.telegram.org/bot${tokens.accessToken}/sendVideo`);
    expect(net.calls[0].body).toEqual({
      chat_id: -1001234567890,
      disable_notification: true,
      caption: "Caption #tag",
      supports_streaming: true,
      width: 1080,
      height: 1920,
      duration: 20,
      video: "https://files.example/clip.mp4",
    });
  });

  it("uploads the bytes itself when the file is too big for a URL or Telegram cannot fetch it", async () => {
    const big = fakeFetch([{ match: "/sendVideo", reply: { json: { ok: true, result: { message_id: 5 } } } }]);
    await telegram.publish(ctx({ account, tokens, fetch: big.fetch, media: [video(30 * MIB)] }));
    expect(big.calls).toHaveLength(1);
    expect(big.calls[0].body).toMatchObject({ chat_id: "-1001234567890", video: { blob: 30 * MIB, type: "video/mp4" } });

    let attempt = 0;
    const flaky = fakeFetch([
      {
        match: "/sendVideo",
        reply: () => (++attempt === 1 ? { status: 400, json: { ok: false, error_code: 400, description: "Bad Request: failed to get HTTP URL content" } } : { json: { ok: true, result: { message_id: 6 } } }),
      },
    ]);
    const result = await telegram.publish(ctx({ account, tokens, fetch: flaky.fetch, media: [video(5 * MIB)] }));
    expect(result).toMatchObject({ status: "published", externalId: "6" });
    expect(flaky.calls).toHaveLength(2);
  });

  it("posts plain text and honours flood-control waits", async () => {
    const net = fakeFetch([{ match: "/sendMessage", reply: { json: { ok: true, result: { message_id: 9 } } } }]);
    await telegram.publish(ctx({ account, tokens, fetch: net.fetch, caption: "Just text" }));
    expect(net.calls[0].body).toEqual({ chat_id: -1001234567890, text: "Just text" });

    const flood = fakeFetch([{ match: "/sendMessage", reply: { status: 429, json: { ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 17 } } } }]);
    await expectProviderError(telegram.publish(ctx({ account, tokens, fetch: flood.fetch, caption: "x" })), {
      code: "rate_limited",
      retryable: true,
      retryAfterSeconds: 17,
    });
  });

  it("checks that the bot can post before connecting a channel", async () => {
    if (telegram.connect.kind !== "token") throw new Error("expected token connect");
    const routes = (member: Record<string, unknown>) =>
      fakeFetch([
        { match: "/getMe", reply: { json: { ok: true, result: { id: 555, username: "my_bot" } } } },
        { match: "/getChatMember", reply: { json: { ok: true, result: member } } },
        { match: "/getChat", reply: { json: { ok: true, result: { id: -1001234567890, type: "channel", title: "My channel", username: "mychannel", linked_chat_id: -1009876543210 } } } },
      ]);

    const ok = routes({ status: "administrator", can_post_messages: true });
    const connected = await telegram.connect.connect({ token: tokens.accessToken, target: "t.me/mychannel" }, ok.fetch);
    expect(connected.profile).toMatchObject({
      externalId: "-1001234567890",
      username: "mychannel",
      displayName: "My channel",
      meta: { botId: "555", botUsername: "my_bot", linkedChatId: "-1009876543210", chatType: "channel" },
    });
    expect(ok.calls.find((c) => c.url.endsWith("/getChat"))!.body).toEqual({ chat_id: "@mychannel" });

    const readOnly = routes({ status: "administrator", can_post_messages: false });
    await expectProviderError(telegram.connect.connect({ token: tokens.accessToken, target: "@mychannel" }, readOnly.fetch), { code: "telegram_not_admin" });

    await expectProviderError(telegram.connect.connect({ token: "not-a-token", target: "@mychannel" }, fakeFetch([]).fetch), { code: "telegram_token_format" });
  });

  it("reads comments and private messages out of webhook updates", () => {
    const comment = parseTelegramUpdate({
      update_id: 1,
      message: {
        message_id: 301,
        message_thread_id: 300,
        date: 1_796_000_000,
        chat: { id: -1009876543210, type: "supergroup" },
        from: { id: 42, first_name: "Aigerim", last_name: "S." },
        text: "Отличное видео!",
        reply_to_message: { message_id: 300, forward_origin: { type: "channel", message_id: 77 } },
      },
    });
    expect(comment).toMatchObject({
      chatId: "-1009876543210",
      messageId: "301",
      threadRootId: "300",
      channelPostId: "77",
      authorName: "Aigerim S.",
      text: "Отличное видео!",
      isAutomaticForward: false,
    });
    expect(comment?.sentAt.toISOString()).toBe(new Date(1_796_000_000_000).toISOString());

    const forwarded = parseTelegramUpdate({ message: { message_id: 300, date: 1, chat: { id: -100, type: "supergroup" }, text: "post", is_automatic_forward: true } });
    expect(forwarded?.isAutomaticForward).toBe(true);

    // Stickers, joins and other updates without text are not inbox material.
    expect(parseTelegramUpdate({ message: { message_id: 1, date: 1, chat: { id: 1, type: "private" } } })).toBeNull();
    expect(parseTelegramUpdate({ channel_post: { message_id: 1 } })).toBeNull();
  });
});
