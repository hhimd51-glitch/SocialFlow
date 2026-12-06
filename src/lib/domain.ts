/**
 * Shared vocabulary of the app: plain constants and types with no server
 * dependencies, so both server code and client components can import them.
 */

export const PROVIDERS = ["tiktok", "instagram", "youtube", "telegram"] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDERS as readonly string[]).includes(value);
}

/** Sorts things that belong to networks into the order of PROVIDERS, keeping ties as they were. */
export function byProvider<T>(items: T[], providerOf: (item: T) => ProviderId): T[] {
  const rank = (item: T) => PROVIDERS.indexOf(providerOf(item));
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .map(({ item }) => item);
}

export const ROLES = ["owner", "admin", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

/** Higher number = more permissions. */
export const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: Role, min: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[min];
}

export const ACCOUNT_STATUSES = ["active", "needs_reauth", "disabled"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const MEDIA_KINDS = ["video", "image"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_STATUSES = ["uploading", "ready", "failed"] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export const MEDIA_SOURCES = ["upload", "drive"] as const;
export type MediaSource = (typeof MEDIA_SOURCES)[number];

/**
 * Lifecycle of one post on one account.
 *
 *   draft ──► scheduled ──► publishing ──► processing ──► published
 *                 ▲             │               │
 *                 └─ retry ─────┤               └──► failed
 *                               └──► failed
 *
 * `publishing`  a worker holds the lock and is talking to the network right now.
 * `processing`  the network accepted the upload and is still working on it (or a
 *               large upload continues on the next tick); we poll until it settles.
 */
export const TARGET_STATUSES = [
  "draft",
  "scheduled",
  "publishing",
  "processing",
  "published",
  "failed",
  "canceled",
] as const;
export type TargetStatus = (typeof TARGET_STATUSES)[number];

/** Summary over all targets of a post. `partial` = some published, some failed. */
export const POST_STATUSES = [
  "draft",
  "scheduled",
  "publishing",
  "published",
  "partial",
  "failed",
  "canceled",
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const POST_ORIGINS = ["manual", "drive"] as const;
export type PostOrigin = (typeof POST_ORIGINS)[number];

export const INBOX_KINDS = ["comment", "message"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

export const INBOX_STATUSES = ["open", "done"] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export const SOURCE_MODES = ["queue", "draft"] as const;
/** `queue`: imported files are scheduled into the next free slots. `draft`: saved as drafts for review. */
export type SourceMode = (typeof SOURCE_MODES)[number];

/* ───────────────────────── per-network post options ───────────────────────── */

export const TIKTOK_PRIVACY_LEVELS = [
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
] as const;
export type TikTokPrivacyLevel = (typeof TIKTOK_PRIVACY_LEVELS)[number];

export type TikTokOptions = {
  /** Required by TikTok; must be one of the creator's current `privacy_level_options`. */
  privacyLevel?: TikTokPrivacyLevel;
  allowComment?: boolean;
  allowDuet?: boolean;
  allowStitch?: boolean;
  /** Commercial content disclosure: promoting the creator's own business. */
  brandOrganic?: boolean;
  /** Commercial content disclosure: paid partnership. Cannot be private. */
  brandContent?: boolean;
  isAiGenerated?: boolean;
};

export const INSTAGRAM_FORMATS = ["reel", "post", "story"] as const;
export type InstagramFormat = (typeof INSTAGRAM_FORMATS)[number];

export type InstagramOptions = {
  format?: InstagramFormat;
  /** Reels only: also show the reel in the profile grid. */
  shareToFeed?: boolean;
};

export const YOUTUBE_PRIVACY = ["public", "unlisted", "private"] as const;
export type YouTubePrivacy = (typeof YOUTUBE_PRIVACY)[number];

export type YouTubeOptions = {
  title?: string;
  privacy?: YouTubePrivacy;
  madeForKids?: boolean;
  tags?: string[];
};

export type TelegramOptions = {
  silent?: boolean;
};

export type TargetOptions = TikTokOptions & InstagramOptions & YouTubeOptions & TelegramOptions;

/* ─────────────────────────────── queue slots ─────────────────────────────── */

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 7];

export const SUPPORTED_LOCALES = ["ru", "en"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "ru";

export function isLocale(value: string | undefined | null): value is Locale {
  return !!value && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** Remembers the language a person picked, so URLs without a prefix open in it. */
export const LOCALE_COOKIE = "sf_locale";
