import "server-only";

import type { TikTokPrivacyLevel } from "@/lib/domain";
import { TIKTOK_PRIVACY_LEVELS } from "@/lib/domain";
import { env } from "@/lib/env";
import { asArray, asNumber, asRecord, asString, formBody, httpError, request, withQuery, type HttpResponse } from "./http";
import type { TikTokCreatorInfo } from "./rules";
import {
  ProviderError,
  type AccountMetrics,
  type ApiContext,
  type ConnectedAccount,
  type FetchLike,
  type PostMetricsEntry,
  type Provider,
  type PublishContext,
  type PublishResult,
  type PublishedPostRef,
  type TokenSet,
} from "./types";

/**
 * TikTok — Login Kit (OAuth v2), Content Posting API (Direct Post) and Display API.
 *
 * Docs: https://developers.tiktok.com/doc/content-posting-api-get-started
 *
 * Two things shape this adapter:
 *  - Posting is asynchronous: init → upload the file in chunks → poll the status.
 *  - Until the developer app passes TikTok's audit, every post is forced to
 *    private visibility and only private accounts can post at all. Nothing in
 *    this code can change that; see docs/platforms.md.
 */

const AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
const API = "https://open.tiktokapis.com";

const DEFAULT_SCOPES = ["user.info.basic", "user.info.profile", "user.info.stats", "video.publish", "video.list"];

function scopes(): string[] {
  const configured = process.env.TIKTOK_SCOPES?.split(",").map((s) => s.trim()).filter(Boolean);
  return configured?.length ? configured : DEFAULT_SCOPES;
}

function credentials() {
  const creds = env.tiktok;
  if (!creds) throw new ProviderError("not_configured", "TikTok app credentials are not set.");
  return creds;
}

/* ───────────────────────────── chunk planning ───────────────────────────── */

const MIB = 1024 * 1024;
/** TikTok accepts chunks of 5–64 MB; the last one may grow to 128 MB to absorb the remainder. */
const PREFERRED_CHUNK = 10 * MIB;
const MAX_SINGLE_UPLOAD = 64 * MIB;

export type ChunkPlan = { chunkSize: number; totalChunks: number };

/**
 * TikTok wants `total_chunk_count = floor(video_size / chunk_size)`: the bytes
 * left over after the last full chunk are appended to it rather than sent as a
 * short extra chunk. Files under two preferred chunks go up in one piece.
 */
export function planChunks(size: number, preferred = PREFERRED_CHUNK): ChunkPlan {
  if (!Number.isInteger(size) || size <= 0) throw new Error("planChunks: size must be a positive integer");
  if (size < 2 * preferred && size <= MAX_SINGLE_UPLOAD) return { chunkSize: size, totalChunks: 1 };
  return { chunkSize: preferred, totalChunks: Math.floor(size / preferred) };
}

/** Inclusive byte range of chunk `index`. */
export function chunkRange(plan: ChunkPlan, size: number, index: number): { start: number; end: number } {
  const start = index * plan.chunkSize;
  const end = index === plan.totalChunks - 1 ? size - 1 : start + plan.chunkSize - 1;
  return { start, end };
}

/* ──────────────────────────────── API calls ──────────────────────────────── */

const ERROR_TEXT: Record<string, string> = {
  spam_risk_too_many_posts: "TikTok's daily posting limit for this account is reached. Try again tomorrow.",
  spam_risk_user_banned_from_posting: "TikTok has blocked this account from posting.",
  reached_active_user_cap: "The app's daily quota of posting users on TikTok is reached. Try again tomorrow.",
  unaudited_client_can_only_post_to_private_accounts:
    "The TikTok app is not audited yet, so it can only post to accounts set to private. Switch the TikTok account to private, or finish TikTok's app audit.",
  privacy_level_option_mismatch: "The chosen visibility is not available for this TikTok account any more. Pick it again.",
  url_ownership_unverified: "The video URL's domain is not verified in the TikTok developer portal.",
  scope_not_authorized: "TikTok access is missing a permission. Reconnect the account.",
  access_token_invalid: "TikTok access has expired. Reconnect the account.",
};

function apiError(res: HttpResponse): ProviderError {
  const error = asRecord(asRecord(res.json).error);
  const code = asString(error.code) ?? "";
  const message = ERROR_TEXT[code] ?? asString(error.message) ?? `TikTok answered with HTTP ${res.status}.`;

  if (code === "access_token_invalid") {
    return new ProviderError(`tiktok_${code}`, message, { reauth: true, status: res.status });
  }
  if (code === "scope_not_authorized") {
    return new ProviderError(`tiktok_${code}`, message, { permission: true, status: res.status });
  }
  if (code === "rate_limit_exceeded" || res.status === 429) {
    return new ProviderError("rate_limited", message, { retryable: true, retryAfterSeconds: 60, status: res.status });
  }
  if (res.status >= 500 || code === "internal_error") {
    return new ProviderError("server_error", message, { retryable: true, status: res.status });
  }
  if (code) return new ProviderError(`tiktok_${code}`, message, { status: res.status });
  return httpError("TikTok", res);
}

/** TikTok wraps every answer as `{ data, error: { code, message, log_id } }` with code "ok" on success. */
async function call(
  fetchImpl: FetchLike,
  accessToken: string,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; query?: Record<string, string> },
): Promise<Record<string, unknown>> {
  const res = await request(fetchImpl, withQuery(`${API}${path}`, init.query ?? {}), {
    method: init.method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body !== undefined ? { "Content-Type": "application/json; charset=UTF-8" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const errorCode = asString(asRecord(asRecord(res.json).error).code);
  if (!res.ok || (errorCode && errorCode !== "ok")) throw apiError(res);
  return asRecord(asRecord(res.json).data);
}

function tokensFromResponse(json: Record<string, unknown>, previous?: TokenSet): TokenSet {
  const accessToken = asString(json.access_token);
  if (!accessToken) throw new ProviderError("tiktok_token_missing", "TikTok did not return an access token.");
  const now = Date.now();
  const expiresIn = asNumber(json.expires_in);
  const refreshExpiresIn = asNumber(json.refresh_expires_in);
  return {
    accessToken,
    // Refresh tokens rotate: always keep the newest one.
    refreshToken: asString(json.refresh_token) ?? previous?.refreshToken,
    accessExpiresAt: expiresIn ? now + expiresIn * 1000 : undefined,
    refreshExpiresAt: refreshExpiresIn ? now + refreshExpiresIn * 1000 : previous?.refreshExpiresAt,
    issuedAt: now,
  };
}

async function tokenRequest(fetchImpl: FetchLike, params: Record<string, string>): Promise<Record<string, unknown>> {
  const { clientKey, clientSecret } = credentials();
  const res = await request(fetchImpl, `${API}/v2/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: formBody({ client_key: clientKey, client_secret: clientSecret, ...params }),
  });
  const json = asRecord(res.json);
  // OAuth errors come back as `{ error, error_description }`, sometimes with HTTP 200.
  const oauthError = typeof json.error === "string" ? json.error : undefined;
  if (!res.ok || oauthError) {
    if (res.status >= 500) throw httpError("TikTok", res);
    throw new ProviderError(
      `tiktok_${oauthError ?? "oauth_error"}`,
      asString(json.error_description) ?? "TikTok rejected the authorisation.",
      { reauth: true, status: res.status },
    );
  }
  return json;
}

function parsePrivacyLevels(value: unknown): TikTokPrivacyLevel[] {
  return asArray(value).filter((v): v is TikTokPrivacyLevel =>
    (TIKTOK_PRIVACY_LEVELS as readonly unknown[]).includes(v),
  );
}

async function fetchCreatorInfo(ctx: ApiContext): Promise<TikTokCreatorInfo> {
  const data = await call(ctx.fetch, ctx.tokens.accessToken, "/v2/post/publish/creator_info/query/", {
    method: "POST",
    body: {},
  });
  return {
    nickname: asString(data.creator_nickname) ?? "",
    username: asString(data.creator_username) ?? "",
    avatarUrl: asString(data.creator_avatar_url),
    privacyLevelOptions: parsePrivacyLevels(data.privacy_level_options),
    commentDisabled: data.comment_disabled === true,
    duetDisabled: data.duet_disabled === true,
    stitchDisabled: data.stitch_disabled === true,
    maxVideoDurationSec: asNumber(data.max_video_post_duration_sec) ?? 180,
  };
}

/* ──────────────────────────────── publishing ──────────────────────────────── */

type UploadState = {
  phase: "upload";
  publishId: string;
  uploadUrl: string;
  chunkSize: number;
  totalChunks: number;
  nextChunk: number;
  size: number;
  startedAt: number;
  restarts: number;
};
type StatusState = { phase: "status"; publishId: string; startedAt: number; restarts: number };
type State = UploadState | StatusState;

const MAX_RESTARTS = 2;
const PROCESSING_TIMEOUT_MS = 30 * 60_000;

const FAIL_REASON_TEXT: Record<string, string> = {
  file_format_check_failed: "TikTok does not accept this file format.",
  duration_check_failed: "The video is longer or shorter than TikTok allows for this account.",
  frame_rate_check_failed: "TikTok does not accept this video's frame rate (23–60 fps is supported).",
  picture_size_check_failed: "TikTok does not accept this video's resolution (360–4096 px per side).",
  publish_cancelled: "The post was cancelled on TikTok's side.",
  auth_removed: "The TikTok account disconnected the app. Reconnect the account.",
  spam_risk_too_many_posts: ERROR_TEXT.spam_risk_too_many_posts,
  spam_risk_user_banned_from_posting: ERROR_TEXT.spam_risk_user_banned_from_posting,
  spam_risk_text: "TikTok flagged the caption as spam.",
  spam_risk: "TikTok flagged the post as spam.",
};

async function initUpload(ctx: PublishContext, restarts: number): Promise<UploadState> {
  const video = ctx.media[0];
  if (!video || video.kind !== "video") {
    throw new ProviderError("tiktok_video_required", "TikTok posts need a video.");
  }
  const privacy = ctx.options.privacyLevel;
  if (!privacy) throw new ProviderError("tiktok_privacy_required", "Choose who can see the TikTok post.");

  // TikTok's guidelines: re-check the creator's options right before posting.
  const creator = await fetchCreatorInfo(ctx);
  if (!creator.privacyLevelOptions.includes(privacy)) {
    throw new ProviderError("tiktok_privacy_level_option_mismatch", ERROR_TEXT.privacy_level_option_mismatch);
  }
  if (video.durationMs != null && video.durationMs > creator.maxVideoDurationSec * 1000) {
    throw new ProviderError(
      "tiktok_duration_check_failed",
      `This TikTok account can post videos up to ${creator.maxVideoDurationSec} seconds.`,
    );
  }

  const plan = planChunks(video.sizeBytes);
  const data = await call(ctx.fetch, ctx.tokens.accessToken, "/v2/post/publish/video/init/", {
    method: "POST",
    body: {
      post_info: {
        title: ctx.caption,
        privacy_level: privacy,
        // Interactions the creator has switched off for the whole account stay off.
        disable_comment: creator.commentDisabled || !ctx.options.allowComment,
        disable_duet: creator.duetDisabled || !ctx.options.allowDuet,
        disable_stitch: creator.stitchDisabled || !ctx.options.allowStitch,
        brand_content_toggle: ctx.options.brandContent === true,
        brand_organic_toggle: ctx.options.brandOrganic === true,
        is_aigc: ctx.options.isAiGenerated === true,
      },
      source_info: {
        source: "FILE_UPLOAD",
        video_size: video.sizeBytes,
        chunk_size: plan.chunkSize,
        total_chunk_count: plan.totalChunks,
      },
    },
  });

  const publishId = asString(data.publish_id);
  const uploadUrl = asString(data.upload_url);
  if (!publishId || !uploadUrl) {
    throw new ProviderError("tiktok_init_incomplete", "TikTok did not return an upload address.", { retryable: true });
  }
  return {
    phase: "upload",
    publishId,
    uploadUrl,
    chunkSize: plan.chunkSize,
    totalChunks: plan.totalChunks,
    nextChunk: 0,
    size: video.sizeBytes,
    startedAt: Date.now(),
    restarts,
  };
}

/** Sends chunks until the file is complete or the time budget runs out. */
async function continueUpload(ctx: PublishContext, state: UploadState): Promise<State | "restart"> {
  const video = ctx.media[0];
  const plan = { chunkSize: state.chunkSize, totalChunks: state.totalChunks };

  while (state.nextChunk < state.totalChunks) {
    if (Date.now() >= ctx.deadline) return state;

    const { start, end } = chunkRange(plan, state.size, state.nextChunk);
    const bytes = await video.read(start, end);
    if (bytes.byteLength !== end - start + 1) {
      throw new ProviderError("storage_short_read", "The stored video file is incomplete.", { retryable: true });
    }

    const res = await request(ctx.fetch, state.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": video.mime,
        "Content-Length": String(bytes.byteLength),
        "Content-Range": `bytes ${start}-${end}/${state.size}`,
      },
      body: bytes as unknown as BodyInit,
      timeoutMs: 120_000,
    });

    if (res.status === 201 || res.status === 206) {
      state = { ...state, nextChunk: state.nextChunk + 1 };
      continue;
    }
    // 403: the upload address expired (it lives for an hour). 404: no such upload.
    // 416: TikTok's idea of the progress differs from ours, e.g. after an interrupted tick.
    // In every case the unfinished upload is abandoned — an incomplete upload is never posted.
    if (res.status === 403 || res.status === 404 || res.status === 416) return "restart";
    if (res.status >= 500 || res.status === 429) {
      throw new ProviderError("server_error", `TikTok upload answered with HTTP ${res.status}.`, {
        retryable: true,
        status: res.status,
      });
    }
    throw new ProviderError("tiktok_upload_rejected", `TikTok rejected the upload (HTTP ${res.status}).`, {
      status: res.status,
    });
  }
  return { phase: "status", publishId: state.publishId, startedAt: state.startedAt, restarts: state.restarts };
}

async function checkStatus(ctx: PublishContext, state: StatusState): Promise<PublishResult | "restart"> {
  const data = await call(ctx.fetch, ctx.tokens.accessToken, "/v2/post/publish/status/fetch/", {
    method: "POST",
    body: { publish_id: state.publishId },
  });
  const status = asString(data.status);

  if (status === "PUBLISH_COMPLETE" || status === "SEND_TO_USER_INBOX") {
    // The field name is misspelled in TikTok's API. It stays empty for posts that
    // are not publicly visible, which includes everything from an unaudited app.
    const postId = asString(asArray(data.publicaly_available_post_id)[0]);
    const username = ctx.account.username;
    return {
      status: "published",
      externalId: postId ?? state.publishId,
      url: postId && username ? `https://www.tiktok.com/@${username}/video/${postId}` : undefined,
    };
  }

  if (status === "FAILED") {
    const reason = asString(data.fail_reason) ?? "unknown";
    if (reason === "internal") return "restart";
    throw new ProviderError(`tiktok_${reason}`, FAIL_REASON_TEXT[reason] ?? `TikTok could not publish the post (${reason}).`, {
      reauth: reason === "auth_removed",
    });
  }

  if (Date.now() - state.startedAt > PROCESSING_TIMEOUT_MS) {
    throw new ProviderError(
      "processing_timeout",
      "TikTok has been processing the video for over 30 minutes. Check the account on TikTok before retrying.",
    );
  }
  return { status: "processing", state, pollAfterSeconds: 15 };
}

function parseState(raw: Record<string, unknown> | null): State | null {
  if (!raw) return null;
  if (raw.phase === "upload" || raw.phase === "status") return raw as unknown as State;
  return null;
}

async function publish(ctx: PublishContext): Promise<PublishResult> {
  let state = parseState(ctx.state);
  const restartsSoFar = asNumber(ctx.state?.restarts) ?? 0;

  for (;;) {
    if (!state) state = await initUpload(ctx, restartsSoFar);

    let outcome: State | PublishResult | "restart";
    if (state.phase === "upload") {
      outcome = await continueUpload(ctx, state);
      if (outcome !== "restart" && outcome.phase === "upload") {
        // Out of time for this tick; pick the upload up again right away.
        return { status: "processing", state: outcome, pollAfterSeconds: 1 };
      }
      if (outcome !== "restart") {
        // Upload finished. Give TikTok a moment before the first status check.
        return { status: "processing", state: outcome, pollAfterSeconds: 10 };
      }
    } else {
      outcome = await checkStatus(ctx, state);
      if (outcome !== "restart") return outcome;
    }

    if (state.restarts >= MAX_RESTARTS) {
      throw new ProviderError("tiktok_upload_failed", "The upload to TikTok kept failing. Try again later.");
    }
    const restarts: number = state.restarts + 1;
    state = await initUpload(ctx, restarts);
  }
}

/* ───────────────────────────────── metrics ───────────────────────────────── */

async function accountMetrics(ctx: ApiContext): Promise<AccountMetrics> {
  try {
    const data = await call(ctx.fetch, ctx.tokens.accessToken, "/v2/user/info/", {
      method: "GET",
      query: { fields: "follower_count,likes_count,video_count" },
    });
    const user = asRecord(data.user);
    return {
      followers: asNumber(user.follower_count),
      likes: asNumber(user.likes_count),
      postsCount: asNumber(user.video_count),
    };
  } catch (error) {
    // Without the user.info.stats scope there is simply nothing to report.
    if (error instanceof ProviderError && error.permission) return {};
    throw error;
  }
}

async function postMetrics(ctx: ApiContext, posts: PublishedPostRef[]): Promise<Map<string, PostMetricsEntry>> {
  const result = new Map<string, PostMetricsEntry>();
  // Posts that never became public only have a publish id, which this endpoint does not know.
  const ids = posts.map((p) => p.externalId).filter((id) => /^\d+$/.test(id));
  for (let i = 0; i < ids.length; i += 20) {
    const data = await call(ctx.fetch, ctx.tokens.accessToken, "/v2/video/query/", {
      method: "POST",
      query: { fields: "id,view_count,like_count,comment_count,share_count" },
      body: { filters: { video_ids: ids.slice(i, i + 20) } },
    });
    for (const raw of asArray(data.videos)) {
      const video = asRecord(raw);
      const id = asString(video.id);
      if (!id) continue;
      result.set(id, {
        views: asNumber(video.view_count),
        likes: asNumber(video.like_count),
        comments: asNumber(video.comment_count),
        shares: asNumber(video.share_count),
      });
    }
  }
  return result;
}

/* ──────────────────────────────── the adapter ──────────────────────────────── */

export const tiktok: Provider = {
  id: "tiktok",
  // Comments and messages are not part of the Content Posting and Display APIs used here; TikTok
  // exposes them only through its separate API for Business, which this adapter does not speak.
  capabilities: { accountMetrics: true, postMetrics: true, comments: "none", messages: "none" },

  connect: {
    kind: "oauth",
    isConfigured: () => env.tiktok !== null,
    authorizeUrl({ state, redirectUri }) {
      return withQuery(AUTHORIZE_URL, {
        client_key: credentials().clientKey,
        scope: scopes().join(","),
        response_type: "code",
        redirect_uri: redirectUri,
        state,
      });
    },
    async exchangeCode({ code, redirectUri, fetch }): Promise<ConnectedAccount> {
      const json = await tokenRequest(fetch, { code, grant_type: "authorization_code", redirect_uri: redirectUri });
      const tokens = tokensFromResponse(json);
      const granted = (asString(json.scope) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const openId = asString(json.open_id);
      if (!openId) throw new ProviderError("tiktok_open_id_missing", "TikTok did not return the account id.");

      const fields = ["open_id", "avatar_url", "display_name"];
      if (granted.includes("user.info.profile")) fields.push("username");
      const data = await call(fetch, tokens.accessToken, "/v2/user/info/", {
        method: "GET",
        query: { fields: fields.join(",") },
      });
      const user = asRecord(data.user);
      const username = asString(user.username);
      return {
        tokens,
        profile: {
          externalId: openId,
          username,
          displayName: asString(user.display_name) ?? username ?? "TikTok",
          avatarUrl: asString(user.avatar_url),
          scopes: granted,
          meta: {},
        },
      };
    },
  },

  async refresh(tokens, fetch) {
    // Access tokens live for a day; renew once less than ten minutes remain.
    if (tokens.accessExpiresAt && tokens.accessExpiresAt - Date.now() > 10 * 60_000) return null;
    if (!tokens.refreshToken) {
      throw new ProviderError("tiktok_refresh_missing", "TikTok access has expired. Reconnect the account.", {
        reauth: true,
      });
    }
    const json = await tokenRequest(fetch, { grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    return tokensFromResponse(json, tokens);
  },

  publish,
  creatorInfo: fetchCreatorInfo,
  accountMetrics,
  postMetrics,
};
