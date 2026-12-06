import "server-only";

import { env } from "@/lib/env";
import { googleApiError, googleAuthorizeUrl, googleExchangeCode, googleRefresh } from "./google";
import { asArray, asNumber, asRecord, asString, request, withQuery } from "./http";
import { effectiveYouTubeTitle } from "./rules";
import {
  ProviderError,
  type AccountMetrics,
  type ApiContext,
  type ConnectedAccount,
  type FetchLike,
  type InboxEntry,
  type PostMetricsEntry,
  type Provider,
  type PublishContext,
  type PublishResult,
  type PublishedPostRef,
  type ReplyTarget,
} from "./types";

/**
 * YouTube Data API v3.
 *
 * Uploads use the resumable protocol
 * (https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol):
 * open a session, then PUT the file in chunks. The session survives between
 * worker ticks, so a large video simply continues where the last tick stopped.
 *
 * Since 2 November 2026 YouTube no longer locks uploads from unaudited API
 * projects to private. The default quota is 100 uploads per project per day.
 */

const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";

export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  // Read the channel and its statistics, read and answer comments.
  "https://www.googleapis.com/auth/youtube.force-ssl",
];

/** Chunks must be multiples of 256 KiB. 8 MiB keeps memory low and progress frequent. */
const CHUNK_BYTES = 8 * 1024 * 1024;

const ERROR_TEXT: Record<string, string> = {
  quotaExceeded: "The YouTube API quota for today is used up. Posting resumes tomorrow (Pacific time).",
  uploadLimitExceeded: "This YouTube channel has reached its upload limit for now. Try again in 24 hours.",
  youtubeSignupRequired: "This Google account has no YouTube channel yet. Create one on youtube.com first.",
  forbidden: "YouTube refused the request for this channel.",
  invalidTitle: "YouTube does not accept this title.",
  invalidDescription: "YouTube does not accept this description.",
  invalidTags: "YouTube does not accept these tags.",
  commentsDisabled: "Comments are turned off for this video.",
};

function apiError(res: { status: number; json: unknown; headers: Headers }): ProviderError {
  const error = googleApiError("YouTube", res);
  const reason = error.code.replace(/^google_/, "");
  const friendly = ERROR_TEXT[reason];
  return friendly ? new ProviderError(`youtube_${reason}`, friendly, { status: error.status }) : error;
}

async function get(ctx: { fetch: FetchLike; accessToken: string }, path: string, query: Record<string, string | number>) {
  const res = await request(ctx.fetch, withQuery(`${API}${path}`, query), {
    headers: { Authorization: `Bearer ${ctx.accessToken}` },
  });
  if (!res.ok) throw apiError(res);
  return asRecord(res.json);
}

async function fetchChannel(fetchImpl: FetchLike, accessToken: string) {
  const json = await get({ fetch: fetchImpl, accessToken }, "/channels", { part: "snippet,statistics", mine: "true" });
  const channel = asRecord(asArray(json.items)[0]);
  const id = asString(channel.id);
  if (!id) throw new ProviderError("youtube_youtubeSignupRequired", ERROR_TEXT.youtubeSignupRequired);
  return { id, snippet: asRecord(channel.snippet), statistics: asRecord(channel.statistics) };
}

/* ──────────────────────────────── publishing ──────────────────────────────── */

type UploadState = {
  phase: "upload";
  sessionUri: string;
  offset: number;
  size: number;
  startedAt: number;
  restarts: number;
  /** Consecutive chunks that YouTube acknowledged without storing anything new. */
  stalls?: number;
};

const MAX_RESTARTS = 2;
const MAX_STALLS = 5;
/** A session that has not finished in this long is abandoned rather than polled forever. */
const UPLOAD_TIMEOUT_MS = 6 * 3_600_000;

function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

async function openSession(ctx: PublishContext, restarts: number): Promise<UploadState> {
  const video = ctx.media[0];
  if (!video || video.kind !== "video") throw new ProviderError("youtube_video_required", "YouTube posts need a video.");

  const title = effectiveYouTubeTitle(ctx.options, ctx.caption);
  if (!title) throw new ProviderError("youtube_title_required", "YouTube needs a title.");

  const res = await request(ctx.fetch, withQuery(UPLOAD_URL, { uploadType: "resumable", part: "snippet,status" }), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ctx.tokens.accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(video.sizeBytes),
      "X-Upload-Content-Type": video.mime,
    },
    body: JSON.stringify({
      snippet: {
        title,
        description: ctx.caption,
        ...(ctx.options.tags?.length ? { tags: ctx.options.tags } : {}),
        // 22 = "People & Blogs", the category YouTube itself defaults to.
        categoryId: "22",
      },
      status: {
        privacyStatus: ctx.options.privacy ?? "public",
        selfDeclaredMadeForKids: ctx.options.madeForKids === true,
      },
    }),
  });
  if (!res.ok) throw apiError(res);
  const sessionUri = res.headers.get("location");
  if (!sessionUri) {
    throw new ProviderError("youtube_session_missing", "YouTube did not open an upload session.", { retryable: true });
  }
  return { phase: "upload", sessionUri, offset: 0, size: video.sizeBytes, startedAt: Date.now(), restarts };
}

/** `Range: bytes=0-N` means bytes 0…N are stored; the next byte to send is N+1. */
function nextOffset(headers: Headers): number {
  const match = /bytes=0-(\d+)/.exec(headers.get("range") ?? "");
  return match ? Number(match[1]) + 1 : 0;
}

function publishedFrom(json: unknown): PublishResult | null {
  const id = asString(asRecord(json).id);
  return id ? { status: "published", externalId: id, url: watchUrl(id) } : null;
}

/** Asks the session how much it has, so a resumed upload continues from YouTube's count, not ours. */
async function queryProgress(ctx: PublishContext, state: UploadState): Promise<PublishResult | number | "restart"> {
  const res = await request(ctx.fetch, state.sessionUri, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ctx.tokens.accessToken}`,
      "Content-Length": "0",
      "Content-Range": `bytes */${state.size}`,
    },
  });
  if (res.status === 308) return nextOffset(res.headers);
  if (res.status === 200 || res.status === 201) {
    // The upload had already completed; YouTube repeats its original answer.
    return publishedFrom(res.json) ?? "restart";
  }
  if (res.status === 404 || res.status === 410) return "restart"; // session expired
  throw apiError(res);
}

async function continueUpload(ctx: PublishContext, initial: UploadState, resumed: boolean): Promise<PublishResult | "restart"> {
  const video = ctx.media[0];
  let state = initial;

  if (resumed) {
    const progress = await queryProgress(ctx, state);
    if (progress === "restart" || typeof progress === "object") return progress;
    state = { ...state, offset: progress };
  }

  if (Date.now() - state.startedAt > UPLOAD_TIMEOUT_MS) {
    throw new ProviderError("youtube_upload_timeout", "The upload to YouTube did not finish in time. Try again.");
  }

  while (state.offset < state.size) {
    if (Date.now() >= ctx.deadline) return { status: "processing", state, pollAfterSeconds: 1 };

    const start = state.offset;
    const end = Math.min(start + CHUNK_BYTES, state.size) - 1;
    const bytes = await video.read(start, end);
    if (bytes.byteLength !== end - start + 1) {
      throw new ProviderError("storage_short_read", "The stored video file is incomplete.", { retryable: true });
    }

    const res = await request(ctx.fetch, state.sessionUri, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${ctx.tokens.accessToken}`,
        "Content-Length": String(bytes.byteLength),
        "Content-Type": video.mime,
        "Content-Range": `bytes ${start}-${end}/${state.size}`,
      },
      body: bytes as unknown as BodyInit,
      timeoutMs: 120_000,
    });

    if (res.status === 308) {
      const offset = nextOffset(res.headers);
      if (offset <= start) {
        // Acknowledged, but nothing new was stored. Wait and re-sync instead of spinning.
        const stalls = (state.stalls ?? 0) + 1;
        if (stalls > MAX_STALLS) return "restart";
        return { status: "processing", state: { ...state, offset, stalls }, pollAfterSeconds: 20 };
      }
      state = { ...state, offset, stalls: 0 };
      continue;
    }
    if (res.status === 200 || res.status === 201) {
      const done = publishedFrom(res.json);
      if (done) return done;
      throw new ProviderError("youtube_no_video_id", "YouTube accepted the upload but returned no video id.");
    }
    if (res.status === 404 || res.status === 410) return "restart";
    if ([500, 502, 503, 504].includes(res.status)) {
      // Interrupted, not lost: keep the session and continue on the next tick.
      return { status: "processing", state, pollAfterSeconds: 20 };
    }
    throw apiError(res);
  }
  // Every byte is acknowledged but the final answer was missed; ask the session for it.
  const progress = await queryProgress(ctx, state);
  if (typeof progress === "object") return progress;
  return "restart";
}

async function publish(ctx: PublishContext): Promise<PublishResult> {
  const raw = ctx.state;
  let state: UploadState | null = raw?.phase === "upload" ? (raw as unknown as UploadState) : null;
  let resumed = state !== null;

  for (;;) {
    const restarts: number = state?.restarts ?? asNumber(raw?.restarts) ?? 0;
    if (!state) state = await openSession(ctx, restarts);

    const outcome = await continueUpload(ctx, state, resumed);
    if (outcome !== "restart") return outcome;

    if (state.restarts >= MAX_RESTARTS) {
      throw new ProviderError("youtube_upload_failed", "The upload to YouTube kept failing. Try again later.");
    }
    state = await openSession(ctx, state.restarts + 1);
    resumed = false;
  }
}

/* ───────────────────────────── metrics and inbox ───────────────────────────── */

async function accountMetrics(ctx: ApiContext): Promise<AccountMetrics> {
  const { statistics } = await fetchChannel(ctx.fetch, ctx.tokens.accessToken);
  return {
    // Channels may hide their subscriber count; then it is simply absent.
    followers: statistics.hiddenSubscriberCount === true ? undefined : asNumber(statistics.subscriberCount),
    views: asNumber(statistics.viewCount),
    postsCount: asNumber(statistics.videoCount),
  };
}

async function postMetrics(ctx: ApiContext, posts: PublishedPostRef[]): Promise<Map<string, PostMetricsEntry>> {
  const result = new Map<string, PostMetricsEntry>();
  const ids = posts.map((p) => p.externalId);
  for (let i = 0; i < ids.length; i += 50) {
    const json = await get({ fetch: ctx.fetch, accessToken: ctx.tokens.accessToken }, "/videos", {
      part: "statistics",
      id: ids.slice(i, i + 50).join(","),
      maxResults: 50,
    });
    for (const raw of asArray(json.items)) {
      const item = asRecord(raw);
      const id = asString(item.id);
      const stats = asRecord(item.statistics);
      if (!id) continue;
      result.set(id, {
        views: asNumber(stats.viewCount),
        likes: asNumber(stats.likeCount),
        comments: asNumber(stats.commentCount),
      });
    }
  }
  return result;
}

function commentEntry(
  raw: unknown,
  channelId: string,
  videoId: string,
  posts: Map<string, PublishedPostRef>,
  parentExternalId?: string,
): InboxEntry | null {
  const comment = asRecord(raw);
  const id = asString(comment.id);
  const snippet = asRecord(comment.snippet);
  const sentAt = new Date(asString(snippet.publishedAt) ?? "");
  if (!id || Number.isNaN(sentAt.getTime())) return null;
  const authorId = asString(asRecord(snippet.authorChannelId).value);
  const post = posts.get(videoId);
  return {
    kind: "comment",
    externalId: id,
    threadId: videoId,
    parentExternalId,
    targetId: post?.targetId,
    contextTitle: post?.title,
    contextUrl: post?.url ?? watchUrl(videoId),
    authorId,
    authorName: asString(snippet.authorDisplayName) ?? "YouTube",
    authorAvatarUrl: asString(snippet.authorProfileImageUrl),
    body: asString(snippet.textOriginal) ?? asString(snippet.textDisplay) ?? "",
    direction: authorId === channelId ? "out" : "in",
    sentAt,
  };
}

async function inbox(ctx: ApiContext, posts: PublishedPostRef[]): Promise<InboxEntry[]> {
  const channelId = ctx.account.externalId;
  const byVideo = new Map(posts.map((p) => [p.externalId, p]));
  const json = await get({ fetch: ctx.fetch, accessToken: ctx.tokens.accessToken }, "/commentThreads", {
    part: "snippet,replies",
    allThreadsRelatedToChannelId: channelId,
    order: "time",
    maxResults: 50,
    textFormat: "plainText",
  });

  const entries: InboxEntry[] = [];
  for (const raw of asArray(json.items)) {
    const thread = asRecord(raw);
    const snippet = asRecord(thread.snippet);
    const videoId = asString(snippet.videoId);
    if (!videoId) continue;
    const top = commentEntry(snippet.topLevelComment, channelId, videoId, byVideo);
    if (!top) continue;
    entries.push(top);
    for (const reply of asArray(asRecord(thread.replies).comments)) {
      const entry = commentEntry(reply, channelId, videoId, byVideo, top.externalId);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

async function reply(ctx: ApiContext, to: ReplyTarget, text: string) {
  // Replies attach to the top-level comment; a reply id has the form `<topLevelId>.<replyId>`.
  const parentId = to.externalId.split(".")[0];
  const res = await request(ctx.fetch, withQuery(`${API}/comments`, { part: "snippet" }), {
    method: "POST",
    headers: { Authorization: `Bearer ${ctx.tokens.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { parentId, textOriginal: text } }),
  });
  if (!res.ok) throw apiError(res);
  const json = asRecord(res.json);
  const id = asString(json.id);
  if (!id) throw new ProviderError("youtube_reply_failed", "YouTube did not confirm the reply.");
  const sentAt = new Date(asString(asRecord(json.snippet).publishedAt) ?? Date.now());
  return { externalId: id, sentAt: Number.isNaN(sentAt.getTime()) ? new Date() : sentAt };
}

export const youtube: Provider = {
  id: "youtube",
  capabilities: { accountMetrics: true, postMetrics: true, comments: "reply", messages: "none" },

  connect: {
    kind: "oauth",
    isConfigured: () => env.google !== null,
    authorizeUrl: ({ state, redirectUri }) => googleAuthorizeUrl({ scopes: YOUTUBE_SCOPES, state, redirectUri }),
    async exchangeCode({ code, redirectUri, fetch }): Promise<ConnectedAccount> {
      const { tokens, scopes } = await googleExchangeCode(fetch, { code, redirectUri });
      const channel = await fetchChannel(fetch, tokens.accessToken);
      const thumbnails = asRecord(channel.snippet.thumbnails);
      return {
        tokens,
        profile: {
          externalId: channel.id,
          username: asString(channel.snippet.customUrl)?.replace(/^@/, ""),
          displayName: asString(channel.snippet.title) ?? "YouTube",
          avatarUrl: asString(asRecord(thumbnails.default).url),
          scopes,
          meta: {},
        },
      };
    },
  },

  refresh: googleRefresh,
  publish,
  accountMetrics,
  postMetrics,
  inbox,
  reply,
};
