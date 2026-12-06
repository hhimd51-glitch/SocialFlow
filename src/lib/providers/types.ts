import "server-only";

import type { InboxKind, MediaKind, ProviderId, TargetOptions } from "@/lib/domain";
import type { TikTokCreatorInfo } from "./rules";

export type FetchLike = typeof fetch;

/** What we keep (encrypted) per connected account. */
export type TokenSet = {
  /** OAuth access token, or the bot token for Telegram. */
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  accessExpiresAt?: number;
  refreshExpiresAt?: number;
  /** When the access token was issued; Instagram only refreshes tokens older than 24 hours. */
  issuedAt?: number;
};

export type AccountProfile = {
  externalId: string;
  username?: string;
  displayName: string;
  avatarUrl?: string;
  scopes: string[];
  meta: Record<string, unknown>;
};

export type ConnectedAccount = { tokens: TokenSet; profile: AccountProfile };

/** The account as an adapter sees it: identity and cached details, no secrets. */
export type AccountRef = {
  id: string;
  provider: ProviderId;
  externalId: string;
  username: string | null;
  meta: Record<string, unknown>;
};

export type PublishMedia = {
  kind: MediaKind;
  mime: string;
  sizeBytes: number;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  fileName: string;
  /** A URL the network's servers can download from for the next `ttlSeconds`. */
  url(ttlSeconds: number): Promise<string>;
  /** Bytes `start…end` inclusive. */
  read(start: number, end: number): Promise<Uint8Array>;
};

export type ApiContext = {
  account: AccountRef;
  tokens: TokenSet;
  fetch: FetchLike;
};

export type PublishContext = ApiContext & {
  caption: string;
  options: TargetOptions;
  media: PublishMedia[];
  /** What the previous call for this target returned as `state`; null on the first call. */
  state: Record<string, unknown> | null;
  /** Which publish attempt this is, starting at 1. Status polls do not count as attempts. */
  attempt: number;
  /** Epoch ms after which the adapter should stop starting long steps and hand back `processing`. */
  deadline: number;
};

/**
 * Publishing is a small state machine. An adapter either finishes in one call
 * or returns `processing` with whatever it needs to continue — an upload
 * offset, a container id, a publish id — and is called again later with it.
 */
export type PublishResult =
  | { status: "published"; externalId: string; url?: string }
  | { status: "processing"; state: Record<string, unknown>; pollAfterSeconds: number };

export type AccountMetrics = {
  followers?: number;
  views?: number;
  likes?: number;
  postsCount?: number;
};

export type PostMetricsEntry = {
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
};

export type PublishedPostRef = {
  targetId: string;
  externalId: string;
  url: string | null;
  title: string;
  publishedAt: Date | null;
};

export type InboxEntry = {
  kind: InboxKind;
  externalId: string;
  threadId: string;
  parentExternalId?: string;
  targetId?: string;
  contextTitle?: string;
  contextUrl?: string;
  authorId?: string;
  authorName: string;
  authorAvatarUrl?: string;
  body: string;
  direction: "in" | "out";
  sentAt: Date;
};

export type ReplyTarget = {
  kind: InboxKind;
  externalId: string;
  threadId: string;
};

export type InboxSupport = "none" | "read" | "reply";

export type Capabilities = {
  /** Lifetime numbers for the account (followers and so on). */
  accountMetrics: boolean;
  postMetrics: boolean;
  comments: InboxSupport;
  messages: InboxSupport;
};

export type OAuthConnect = {
  kind: "oauth";
  isConfigured(): boolean;
  authorizeUrl(params: { state: string; redirectUri: string }): string;
  exchangeCode(params: { code: string; redirectUri: string; fetch: FetchLike }): Promise<ConnectedAccount>;
};

/** Networks without OAuth: the user pastes credentials (Telegram's bot token and channel). */
export type TokenConnect = {
  kind: "token";
  connect(input: { token: string; target: string }, fetch: FetchLike): Promise<ConnectedAccount>;
};

export interface Provider {
  readonly id: ProviderId;
  readonly capabilities: Capabilities;
  readonly connect: OAuthConnect | TokenConnect;

  /**
   * New tokens when the current access token is close to expiry, otherwise null.
   * Throws ProviderError with `reauth` when the grant itself is gone.
   */
  refresh?(tokens: TokenSet, fetch: FetchLike): Promise<TokenSet | null>;

  publish(ctx: PublishContext): Promise<PublishResult>;

  /** TikTok only: the creator's current posting options, required by its posting guidelines. */
  creatorInfo?(ctx: ApiContext): Promise<TikTokCreatorInfo>;

  accountMetrics?(ctx: ApiContext): Promise<AccountMetrics>;
  postMetrics?(ctx: ApiContext, posts: PublishedPostRef[]): Promise<Map<string, PostMetricsEntry>>;

  /** Recent comments and messages. `posts` are our published posts on this account, newest first. */
  inbox?(ctx: ApiContext, posts: PublishedPostRef[]): Promise<InboxEntry[]>;
  reply?(ctx: ApiContext, to: ReplyTarget, text: string): Promise<{ externalId: string; sentAt: Date }>;

  /** Called once after connecting and again on disconnect (Telegram registers its webhook here). */
  afterConnect?(ctx: ApiContext): Promise<Record<string, unknown> | void>;
  beforeDisconnect?(ctx: ApiContext): Promise<void>;
}

/**
 * Every failure an adapter reports. The worker decides what to do from the
 * flags, not from the text.
 */
export class ProviderError extends Error {
  readonly code: string;
  /** Worth trying again later without any change (network trouble, rate limit, 5xx). */
  readonly retryable: boolean;
  /** The grant is gone: the user has to reconnect the account. */
  readonly reauth: boolean;
  /**
   * The grant is fine but lacks a permission for this particular call. Fatal
   * for publishing; background sync treats it as "this feature is not available".
   */
  readonly permission: boolean;
  readonly retryAfterSeconds?: number;
  readonly status?: number;

  constructor(
    code: string,
    message: string,
    opts: {
      retryable?: boolean;
      reauth?: boolean;
      permission?: boolean;
      retryAfterSeconds?: number;
      status?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "ProviderError";
    this.code = code;
    this.retryable = opts.retryable ?? false;
    this.reauth = opts.reauth ?? false;
    this.permission = opts.permission ?? false;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.status = opts.status;
  }
}

export function isProviderError(error: unknown): error is ProviderError {
  return error instanceof ProviderError;
}
