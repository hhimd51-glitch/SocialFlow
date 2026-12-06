import "server-only";

import { env } from "@/lib/env";
import { asArray, asNumber, asRecord, asString, httpError, request, withQuery, type HttpResponse } from "./http";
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
  type TokenSet,
} from "./types";

/**
 * Instagram API with Instagram Login ("Business Login for Instagram").
 *
 * Works with professional accounts (Business or Creator) and needs no Facebook
 * Page. Docs: https://developers.facebook.com/docs/instagram-platform
 *
 * Publishing is two steps with a wait in between: create a media container
 * (Instagram downloads the file from our signed URL), poll until it is
 * FINISHED, then publish the container.
 */

const AUTHORIZE_URL = "https://www.instagram.com/oauth/authorize";
const SHORT_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const GRAPH = "https://graph.instagram.com";

function version(): string {
  return process.env.INSTAGRAM_GRAPH_VERSION?.trim() || "v26.0";
}

const DEFAULT_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_comments",
  "instagram_business_manage_messages",
  "instagram_business_manage_insights",
];

function scopes(): string[] {
  const configured = process.env.INSTAGRAM_SCOPES?.split(",").map((s) => s.trim()).filter(Boolean);
  return configured?.length ? configured : DEFAULT_SCOPES;
}

function credentials() {
  const creds = env.instagram;
  if (!creds) throw new ProviderError("not_configured", "Instagram app credentials are not set.");
  return creds;
}

const DAY_MS = 86_400_000;

/* ──────────────────────────────── API calls ──────────────────────────────── */

/** Graph errors: `{ error: { message, type, code, error_subcode, error_user_msg } }`. */
function apiError(res: HttpResponse): ProviderError {
  const error = asRecord(asRecord(res.json).error);
  const code = asNumber(error.code);
  const subcode = asNumber(error.error_subcode);
  const message =
    asString(error.error_user_msg) ?? asString(error.message) ?? `Instagram answered with HTTP ${res.status}.`;

  // 190: the access token is invalid or expired.
  if (code === 190 || res.status === 401) {
    return new ProviderError("instagram_token_invalid", "Instagram access has expired. Reconnect the account.", {
      reauth: true,
      status: res.status,
    });
  }
  // 10 / 200–299: a permission is missing.
  if (code === 10 || (code !== undefined && code >= 200 && code <= 299)) {
    return new ProviderError("instagram_permission_missing", message, { permission: true, status: res.status });
  }
  // 2207042: the account's limit of API-published posts per 24 hours is reached.
  if (subcode === 2207042) {
    return new ProviderError(
      "instagram_publish_limit",
      "Instagram's limit of posts published through the API in 24 hours is reached for this account.",
      { status: res.status },
    );
  }
  // 4, 17, 32, 613: application- or account-level rate limits.
  if (code === 4 || code === 17 || code === 32 || code === 613 || res.status === 429) {
    return new ProviderError("rate_limited", message, { retryable: true, retryAfterSeconds: 300, status: res.status });
  }
  // 1, 2: temporary trouble on Meta's side.
  if (code === 1 || code === 2 || res.status >= 500) {
    return new ProviderError("server_error", message, { retryable: true, status: res.status });
  }
  if (code !== undefined) {
    return new ProviderError(`instagram_${subcode ?? code}`, message, { status: res.status });
  }
  return httpError("Instagram", res);
}

async function graphGet(
  ctx: { fetch: FetchLike; accessToken: string },
  path: string,
  query: Record<string, string | number> = {},
): Promise<Record<string, unknown>> {
  const res = await request(ctx.fetch, withQuery(`${GRAPH}/${version()}${path}`, query), {
    headers: { Authorization: `Bearer ${ctx.accessToken}` },
  });
  if (!res.ok || asRecord(res.json).error) throw apiError(res);
  return asRecord(res.json);
}

async function graphPost(
  ctx: { fetch: FetchLike; accessToken: string },
  path: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await request(ctx.fetch, `${GRAPH}/${version()}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ctx.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok || asRecord(res.json).error) throw apiError(res);
  return asRecord(res.json);
}

const api = (ctx: ApiContext) => ({ fetch: ctx.fetch, accessToken: ctx.tokens.accessToken });

/* ───────────────────────────────── tokens ───────────────────────────────── */

async function exchangeForLongLived(fetchImpl: FetchLike, shortToken: string): Promise<TokenSet> {
  const res = await request(
    fetchImpl,
    withQuery(`${GRAPH}/access_token`, {
      grant_type: "ig_exchange_token",
      client_secret: credentials().appSecret,
      access_token: shortToken,
    }),
  );
  if (!res.ok) throw apiError(res);
  return longLivedFrom(asRecord(res.json));
}

function longLivedFrom(json: Record<string, unknown>): TokenSet {
  const accessToken = asString(json.access_token);
  if (!accessToken) throw new ProviderError("instagram_token_missing", "Instagram did not return an access token.");
  const now = Date.now();
  // Long-lived tokens last about 60 days and have no separate refresh token:
  // the token itself is exchanged for a fresh one before it expires.
  const expiresIn = asNumber(json.expires_in) ?? 60 * 86_400;
  return { accessToken, accessExpiresAt: now + expiresIn * 1000, issuedAt: now };
}

/* ──────────────────────────────── publishing ──────────────────────────────── */

type ContainerState = { phase: "container"; containerId: string; startedAt: number };

const CONTAINER_TIMEOUT_MS = 20 * 60_000;

async function createContainer(ctx: PublishContext): Promise<ContainerState> {
  const item = ctx.media[0];
  if (!item) throw new ProviderError("instagram_media_required", "Instagram posts need a photo or a video.");

  const format = ctx.options.format ?? (item.kind === "image" ? "post" : "reel");
  // Instagram fetches the file itself, so the link has to outlive its processing.
  const url = await item.url(6 * 3600);
  const body: Record<string, unknown> = {};

  if (format === "story") {
    body.media_type = "STORIES";
    body[item.kind === "video" ? "video_url" : "image_url"] = url;
  } else if (item.kind === "video") {
    // Every video published through the API becomes a reel.
    body.media_type = "REELS";
    body.video_url = url;
    body.caption = ctx.caption;
    body.share_to_feed = ctx.options.shareToFeed !== false;
  } else {
    body.image_url = url;
    body.caption = ctx.caption;
  }

  const json = await graphPost(api(ctx), `/${ctx.account.externalId}/media`, body);
  const containerId = asString(json.id);
  if (!containerId) {
    throw new ProviderError("instagram_container_missing", "Instagram did not create the post container.", {
      retryable: true,
    });
  }
  return { phase: "container", containerId, startedAt: Date.now() };
}

async function publishedMedia(ctx: PublishContext, mediaId: string): Promise<PublishResult> {
  let url: string | undefined;
  try {
    url = asString((await graphGet(api(ctx), `/${mediaId}`, { fields: "permalink" })).permalink);
  } catch {
    // The post is live either way; a missing link is not worth failing over.
  }
  return { status: "published", externalId: mediaId, url };
}

async function advanceContainer(ctx: PublishContext, state: ContainerState): Promise<PublishResult> {
  const container = await graphGet(api(ctx), `/${state.containerId}`, { fields: "status_code,status" });
  const status = asString(container.status_code);

  if (status === "FINISHED") {
    const json = await graphPost(api(ctx), `/${ctx.account.externalId}/media_publish`, {
      creation_id: state.containerId,
    });
    const mediaId = asString(json.id);
    if (!mediaId) throw new ProviderError("instagram_publish_incomplete", "Instagram did not confirm the post.");
    return publishedMedia(ctx, mediaId);
  }

  if (status === "PUBLISHED") {
    // A previous attempt published the container but its answer never reached us.
    // The container does not say which post it became, so take the newest one.
    const recent = await graphGet(api(ctx), `/${ctx.account.externalId}/media`, { fields: "id,permalink", limit: 1 });
    const media = asRecord(asArray(recent.data)[0]);
    const mediaId = asString(media.id);
    if (mediaId) return { status: "published", externalId: mediaId, url: asString(media.permalink) };
    throw new ProviderError("instagram_publish_incomplete", "Instagram published the post but did not return it.");
  }

  if (status === "ERROR" || status === "EXPIRED") {
    throw new ProviderError(
      `instagram_container_${status.toLowerCase()}`,
      asString(container.status) ?? "Instagram could not process the file. Check its format, length and size.",
    );
  }

  if (Date.now() - state.startedAt > CONTAINER_TIMEOUT_MS) {
    throw new ProviderError("processing_timeout", "Instagram has been processing the file for too long. Try again.");
  }
  // IN_PROGRESS: Meta suggests checking about once a minute.
  return { status: "processing", state, pollAfterSeconds: 30 };
}

async function publish(ctx: PublishContext): Promise<PublishResult> {
  if (ctx.state?.phase === "container") return advanceContainer(ctx, ctx.state as unknown as ContainerState);

  const state = await createContainer(ctx);
  // Photos are usually ready at once; videos need a moment.
  if (ctx.media[0]?.kind === "image") return advanceContainer(ctx, state);
  return { status: "processing", state, pollAfterSeconds: 20 };
}

/* ───────────────────────────── metrics and inbox ───────────────────────────── */

async function accountMetrics(ctx: ApiContext): Promise<AccountMetrics> {
  const me = await graphGet(api(ctx), "/me", { fields: "followers_count,media_count" });
  return { followers: asNumber(me.followers_count), postsCount: asNumber(me.media_count) };
}

async function postMetrics(ctx: ApiContext, posts: PublishedPostRef[]): Promise<Map<string, PostMetricsEntry>> {
  const result = new Map<string, PostMetricsEntry>();
  let insightsAllowed = true;

  // One or two calls per post, so keep to the most recent ones.
  for (const post of posts.slice(0, 25)) {
    try {
      const media = await graphGet(api(ctx), `/${post.externalId}`, { fields: "like_count,comments_count" });
      const entry: PostMetricsEntry = { likes: asNumber(media.like_count), comments: asNumber(media.comments_count) };

      if (insightsAllowed) {
        try {
          const insights = await graphGet(api(ctx), `/${post.externalId}/insights`, { metric: "views,shares" });
          for (const raw of asArray(insights.data)) {
            const metric = asRecord(raw);
            const value =
              asNumber(asRecord(metric.total_value).value) ?? asNumber(asRecord(asArray(metric.values)[0]).value);
            if (metric.name === "views") entry.views = value;
            if (metric.name === "shares") entry.shares = value;
          }
        } catch (error) {
          // No insights permission (or the media type has none): likes and comments still count.
          if (error instanceof ProviderError && error.permission) insightsAllowed = false;
          else if (error instanceof ProviderError && (error.retryable || error.reauth)) throw error;
        }
      }
      result.set(post.externalId, entry);
    } catch (error) {
      if (error instanceof ProviderError && (error.retryable || error.reauth)) throw error;
      // A deleted post should not stop the rest.
    }
  }
  return result;
}

function commentEntry(
  raw: unknown,
  ownUsername: string | null,
  post: PublishedPostRef,
  parentExternalId?: string,
): InboxEntry | null {
  const comment = asRecord(raw);
  const id = asString(comment.id);
  const sentAt = new Date(asString(comment.timestamp) ?? "");
  if (!id || Number.isNaN(sentAt.getTime())) return null;
  const from = asRecord(comment.from);
  const username = asString(comment.username) ?? asString(from.username) ?? "";
  return {
    kind: "comment",
    externalId: id,
    threadId: post.externalId,
    parentExternalId,
    targetId: post.targetId,
    contextTitle: post.title,
    contextUrl: post.url ?? undefined,
    authorId: asString(from.id),
    authorName: username || "Instagram",
    body: asString(comment.text) ?? "",
    direction: ownUsername && username === ownUsername ? "out" : "in",
    sentAt,
  };
}

async function fetchComments(ctx: ApiContext, posts: PublishedPostRef[]): Promise<InboxEntry[]> {
  const entries: InboxEntry[] = [];
  for (const post of posts.slice(0, 15)) {
    let json: Record<string, unknown>;
    try {
      json = await graphGet(api(ctx), `/${post.externalId}/comments`, {
        fields: "id,text,timestamp,username,from,replies{id,text,timestamp,username,from}",
        limit: 50,
      });
    } catch (error) {
      if (error instanceof ProviderError && (error.retryable || error.reauth)) throw error;
      continue;
    }
    for (const raw of asArray(json.data)) {
      const top = commentEntry(raw, ctx.account.username, post);
      if (!top) continue;
      entries.push(top);
      for (const reply of asArray(asRecord(asRecord(raw).replies).data)) {
        const entry = commentEntry(reply, ctx.account.username, post, top.externalId);
        if (entry) entries.push(entry);
      }
    }
  }
  return entries;
}

async function fetchMessages(ctx: ApiContext): Promise<InboxEntry[]> {
  const ownId = ctx.account.externalId;
  const json = await graphGet(api(ctx), "/me/conversations", {
    platform: "instagram",
    fields: "participants,messages.limit(10){id,created_time,from,to,message}",
    limit: 20,
  });

  const entries: InboxEntry[] = [];
  for (const raw of asArray(json.data)) {
    const conversation = asRecord(raw);
    const participants = asArray(asRecord(conversation.participants).data).map(asRecord);
    const other = participants.find((p) => asString(p.id) !== ownId);
    const otherId = asString(other?.id);
    if (!otherId) continue;
    const otherName = asString(other?.username) ?? "Instagram";

    for (const rawMessage of asArray(asRecord(conversation.messages).data)) {
      const message = asRecord(rawMessage);
      const id = asString(message.id);
      const text = asString(message.message);
      const sentAt = new Date(asString(message.created_time) ?? "");
      // Attachments, reactions and unsent messages have no text; skip them.
      if (!id || !text || Number.isNaN(sentAt.getTime())) continue;
      const fromId = asString(asRecord(message.from).id);
      const outgoing = fromId === ownId;
      entries.push({
        kind: "message",
        externalId: id,
        // The thread is the other person: replies are addressed to their scoped id.
        threadId: otherId,
        authorId: fromId,
        authorName: outgoing ? (ctx.account.username ?? "You") : otherName,
        contextTitle: otherName,
        body: text,
        direction: outgoing ? "out" : "in",
        sentAt,
      });
    }
  }
  return entries;
}

async function inbox(ctx: ApiContext, posts: PublishedPostRef[]): Promise<InboxEntry[]> {
  const comments = await fetchComments(ctx, posts);
  try {
    return [...comments, ...(await fetchMessages(ctx))];
  } catch (error) {
    // Messaging needs its own permission; comments are still worth returning without it.
    if (error instanceof ProviderError && !error.retryable && !error.reauth) return comments;
    throw error;
  }
}

async function reply(ctx: ApiContext, to: ReplyTarget, text: string) {
  if (to.kind === "comment") {
    const json = await graphPost(api(ctx), `/${to.externalId}/replies`, { message: text });
    const id = asString(json.id);
    if (!id) throw new ProviderError("instagram_reply_failed", "Instagram did not confirm the reply.");
    return { externalId: id, sentAt: new Date() };
  }
  // Direct messages can only be answered within 24 hours of the person's last message.
  const json = await graphPost(api(ctx), `/${ctx.account.externalId}/messages`, {
    recipient: { id: to.threadId },
    message: { text },
  });
  const id = asString(json.message_id) ?? asString(json.id);
  if (!id) throw new ProviderError("instagram_reply_failed", "Instagram did not confirm the message.");
  return { externalId: id, sentAt: new Date() };
}

/* ──────────────────────────────── the adapter ──────────────────────────────── */

export const instagram: Provider = {
  id: "instagram",
  capabilities: { accountMetrics: true, postMetrics: true, comments: "reply", messages: "reply" },

  connect: {
    kind: "oauth",
    isConfigured: () => env.instagram !== null,
    authorizeUrl({ state, redirectUri }) {
      return withQuery(AUTHORIZE_URL, {
        client_id: credentials().appId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: scopes().join(","),
        state,
      });
    },
    async exchangeCode({ code, redirectUri, fetch }): Promise<ConnectedAccount> {
      const { appId, appSecret } = credentials();
      const form = new FormData();
      form.set("client_id", appId);
      form.set("client_secret", appSecret);
      form.set("grant_type", "authorization_code");
      form.set("redirect_uri", redirectUri);
      // Instagram appends "#_" to the redirect; it is not part of the code.
      form.set("code", code.replace(/#_$/, ""));

      const res = await request(fetch, SHORT_TOKEN_URL, { method: "POST", body: form });
      const json = asRecord(res.json);
      if (!res.ok || json.error_type || json.error) {
        if (res.status >= 500) throw httpError("Instagram", res);
        throw new ProviderError(
          "instagram_oauth_error",
          asString(json.error_message) ?? asString(asRecord(json.error).message) ?? "Instagram rejected the authorisation.",
          { reauth: true, status: res.status },
        );
      }
      // The answer is either the object itself or wrapped as `{ data: [ … ] }`.
      const grant = asRecord(asArray(json.data)[0] ?? json);
      const shortToken = asString(grant.access_token);
      if (!shortToken) throw new ProviderError("instagram_token_missing", "Instagram did not return an access token.");
      const permissions = grant.permissions;
      const granted = Array.isArray(permissions)
        ? permissions.map(String)
        : (asString(permissions) ?? "").split(",").map((s) => s.trim()).filter(Boolean);

      const tokens = await exchangeForLongLived(fetch, shortToken);
      const me = await graphGet({ fetch, accessToken: tokens.accessToken }, "/me", {
        fields: "user_id,username,name,account_type,profile_picture_url",
      });
      const userId = asString(me.user_id) ?? asString(grant.user_id);
      if (!userId) throw new ProviderError("instagram_user_missing", "Instagram did not return the account id.");
      const username = asString(me.username);
      return {
        tokens,
        profile: {
          externalId: userId,
          username,
          displayName: asString(me.name) || username || "Instagram",
          avatarUrl: asString(me.profile_picture_url),
          scopes: granted,
          meta: { accountType: asString(me.account_type) ?? null },
        },
      };
    },
  },

  async refresh(tokens, fetch) {
    const now = Date.now();
    const expiresAt = tokens.accessExpiresAt ?? 0;
    if (expiresAt && expiresAt <= now) {
      throw new ProviderError("instagram_token_invalid", "Instagram access has expired. Reconnect the account.", {
        reauth: true,
      });
    }
    // Renew during the last two weeks of the token's life. Instagram refuses to
    // refresh a token that is less than 24 hours old.
    const dueSoon = expiresAt - now < 14 * DAY_MS;
    const oldEnough = now - (tokens.issuedAt ?? 0) > DAY_MS;
    if (!dueSoon || !oldEnough) return null;

    const res = await request(
      fetch,
      withQuery(`${GRAPH}/refresh_access_token`, { grant_type: "ig_refresh_token", access_token: tokens.accessToken }),
    );
    if (!res.ok) throw apiError(res);
    return longLivedFrom(asRecord(res.json));
  },

  publish,
  accountMetrics,
  postMetrics,
  inbox,
  reply,
};
