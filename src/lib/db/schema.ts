import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  AccountStatus,
  InboxKind,
  InboxStatus,
  MediaKind,
  MediaSource,
  MediaStatus,
  PostOrigin,
  PostStatus,
  ProviderId,
  Role,
  SourceMode,
  TargetOptions,
  TargetStatus,
} from "@/lib/domain";

/**
 * Everything lives in the `app` schema rather than `public`.
 *
 * On Supabase the Data API (PostgREST) only serves the schemas it is told to
 * expose, `public` by default, and the `anon` / `authenticated` roles have no
 * grants here. The browser therefore cannot reach these tables with the
 * publishable key: all access goes through the Next.js server, which checks
 * workspace membership itself (see src/lib/auth/access.ts).
 */
export const app = pgSchema("app");

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const tstz = (name: string) => timestamp(name, { withTimezone: true });

/* ─────────────────────────── people and workspaces ─────────────────────────── */

/**
 * Mirror of the signed-in identity (Supabase Auth user id, or the local dev
 * user). Created on first sign-in; there is deliberately no foreign key to
 * `auth.users`, so the same schema runs on any Postgres.
 */
export const users = app.table("users", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  avatarUrl: text("avatar_url"),
  createdAt: createdAt(),
});

export const workspaces = app.table("workspaces", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** IANA time zone. Queue slots and the calendar are expressed in this zone. */
  timezone: text("timezone").notNull().default("UTC"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const workspaceMembers = app.table(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<Role>().notNull().default("editor"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index("workspace_members_user_idx").on(t.userId)],
);

export const workspaceInvites = app.table(
  "workspace_invites",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    role: text("role").$type<Role>().notNull().default("editor"),
    /** SHA-256 of the invite token; the token itself only ever exists in the link. */
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: tstz("expires_at").notNull(),
    acceptedAt: tstz("accepted_at"),
    acceptedBy: uuid("accepted_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("workspace_invites_workspace_idx").on(t.workspaceId)],
);

/* ─────────────────────────────── social accounts ─────────────────────────────── */

export const socialAccounts = app.table(
  "social_accounts",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").$type<ProviderId>().notNull(),
    /** The network's own id: TikTok open_id, Instagram user id, YouTube channel id, Telegram chat id. */
    externalId: text("external_id").notNull(),
    username: text("username"),
    displayName: text("display_name").notNull(),
    avatarUrl: text("avatar_url"),
    status: text("status").$type<AccountStatus>().notNull().default("active"),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Provider-specific, non-secret details (cached creator info, channel ids, …). */
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** Sandbox accounts never touch a real network: publishing is simulated. */
    sandbox: boolean("sandbox").notNull().default(false),
    lastError: text("last_error"),
    lastSyncedAt: tstz("last_synced_at"),
    connectedBy: uuid("connected_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("social_accounts_identity_idx").on(t.workspaceId, t.provider, t.externalId),
    index("social_accounts_workspace_idx").on(t.workspaceId),
  ],
);

/**
 * Tokens, kept apart from the account row so that ordinary queries can never
 * select them by accident. `payload` is AES-256-GCM ciphertext (src/lib/crypto.ts).
 */
export const socialAccountSecrets = app.table("social_account_secrets", {
  accountId: uuid("account_id")
    .primaryKey()
    .references(() => socialAccounts.id, { onDelete: "cascade" }),
  payload: text("payload").notNull(),
  accessExpiresAt: tstz("access_expires_at"),
  refreshExpiresAt: tstz("refresh_expires_at"),
  updatedAt: updatedAt(),
});

/* ─────────────────────────────────── media ─────────────────────────────────── */

export const mediaAssets = app.table(
  "media_assets",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").$type<MediaKind>().notNull(),
    status: text("status").$type<MediaStatus>().notNull().default("uploading"),
    storageKey: text("storage_key").notNull(),
    thumbKey: text("thumb_key"),
    mime: text("mime").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    durationMs: integer("duration_ms"),
    width: integer("width"),
    height: integer("height"),
    originalName: text("original_name").notNull(),
    source: text("source").$type<MediaSource>().notNull().default("upload"),
    /** For imported files: the id in the source (Google Drive file id). */
    sourceRef: text("source_ref"),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("media_assets_workspace_idx").on(t.workspaceId, t.createdAt),
    // One import per source file per workspace, so a re-sync never duplicates.
    uniqueIndex("media_assets_source_ref_idx")
      .on(t.workspaceId, t.source, t.sourceRef)
      .where(sql`${t.sourceRef} is not null`),
  ],
);

/* ─────────────────────────────────── posts ─────────────────────────────────── */

export const posts = app.table(
  "posts",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    caption: text("caption").notNull().default(""),
    /** Summary of the targets, maintained by recomputePostStatus(). */
    status: text("status").$type<PostStatus>().notNull().default("draft"),
    /** Earliest scheduled time across targets; drives the calendar. */
    scheduledAt: tstz("scheduled_at"),
    origin: text("origin").$type<PostOrigin>().notNull().default("manual"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("posts_workspace_schedule_idx").on(t.workspaceId, t.scheduledAt),
    index("posts_workspace_status_idx").on(t.workspaceId, t.status),
  ],
);

export const postMedia = app.table(
  "post_media",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "restrict" }),
    position: smallint("position").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.postId, t.position] }), index("post_media_media_idx").on(t.mediaId)],
);

export const postTargets = app.table(
  "post_targets",
  {
    id: id(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    /** Denormalised from the post for cheap workspace-scoped queries. */
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => socialAccounts.id, { onDelete: "cascade" }),
    status: text("status").$type<TargetStatus>().notNull().default("draft"),
    scheduledAt: tstz("scheduled_at"),
    /** Overrides the post caption on this network only. */
    captionOverride: text("caption_override"),
    options: jsonb("options").$type<TargetOptions>().notNull().default(sql`'{}'::jsonb`),

    externalId: text("external_id"),
    externalUrl: text("external_url"),
    publishedAt: tstz("published_at"),

    /** Number of publish attempts started so far. */
    attempts: integer("attempts").notNull().default(0),
    /** Earliest time the worker should look at this target again (retry backoff or status poll). */
    nextAttemptAt: tstz("next_attempt_at"),
    lockedUntil: tstz("locked_until"),
    lockedBy: text("locked_by"),
    /** Continuation data for multi-step publishing (upload offsets, container ids, publish ids). */
    providerState: jsonb("provider_state").$type<Record<string, unknown>>(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("post_targets_post_account_idx").on(t.postId, t.accountId),
    // The worker's hot path: "what is due?"
    index("post_targets_due_idx").on(t.status, t.scheduledAt),
    index("post_targets_workspace_schedule_idx").on(t.workspaceId, t.scheduledAt),
    index("post_targets_account_idx").on(t.accountId, t.scheduledAt),
  ],
);

/** Append-only trail of what the worker did with a target; shown on the post page. */
export const publishEvents = app.table(
  "publish_events",
  {
    id: id(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => postTargets.id, { onDelete: "cascade" }),
    level: text("level").$type<"info" | "warn" | "error">().notNull().default("info"),
    code: text("code").notNull(),
    message: text("message"),
    createdAt: createdAt(),
  },
  (t) => [index("publish_events_target_idx").on(t.targetId, t.createdAt)],
);

/* ───────────────────────────────── the queue ───────────────────────────────── */

/**
 * A recurring posting time, e.g. "every Tuesday at 13:30" in the workspace time
 * zone. `accountId` null means the slot applies to every account.
 */
export const queueSlots = app.table(
  "queue_slots",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").references(() => socialAccounts.id, { onDelete: "cascade" }),
    /** ISO weekday, 1 = Monday … 7 = Sunday. */
    weekday: smallint("weekday").notNull(),
    /** Minutes after local midnight, 0…1439. */
    minuteOfDay: smallint("minute_of_day").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("queue_slots_workspace_idx").on(t.workspaceId, t.weekday, t.minuteOfDay)],
);

/* ───────────────────────────── content sources ───────────────────────────── */

export type DriveSourceConfig = {
  /** Empty until the folder has been chosen. */
  folderId: string;
  folderName: string;
  /** Accounts that receive every imported file. */
  accountIds: string[];
  /** Per-network settings chosen once for the whole import (TikTok visibility and so on), by account id. */
  accountOptions?: Record<string, TargetOptions>;
  mode: SourceMode;
  /** `{name}` is replaced with the file name without its extension. */
  captionTemplate: string;
};

export const contentSources = app.table(
  "content_sources",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"google_drive">().notNull(),
    /** The connected Google account, shown in the UI. */
    accountLabel: text("account_label").notNull(),
    config: jsonb("config").$type<DriveSourceConfig>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    sandbox: boolean("sandbox").notNull().default(false),
    lastSyncedAt: tstz("last_synced_at"),
    lastError: text("last_error"),
    /** Files imported over the lifetime of the source. */
    importedCount: integer("imported_count").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("content_sources_workspace_idx").on(t.workspaceId)],
);

export const contentSourceSecrets = app.table("content_source_secrets", {
  sourceId: uuid("source_id")
    .primaryKey()
    .references(() => contentSources.id, { onDelete: "cascade" }),
  payload: text("payload").notNull(),
  accessExpiresAt: tstz("access_expires_at"),
  updatedAt: updatedAt(),
});

/* ───────────────────────────────── analytics ───────────────────────────────── */

/** One row per account per day (UTC date of capture); the latest capture of the day wins. */
export const accountMetricsDaily = app.table(
  "account_metrics_daily",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => socialAccounts.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    followers: integer("followers"),
    /** Lifetime totals as reported by the network; null when it does not report them. */
    views: bigint("views", { mode: "number" }),
    likes: bigint("likes", { mode: "number" }),
    postsCount: integer("posts_count"),
    capturedAt: tstz("captured_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.day] })],
);

/** Latest known numbers for a published target. */
export const postMetrics = app.table("post_metrics", {
  targetId: uuid("target_id")
    .primaryKey()
    .references(() => postTargets.id, { onDelete: "cascade" }),
  views: bigint("views", { mode: "number" }),
  likes: bigint("likes", { mode: "number" }),
  comments: bigint("comments", { mode: "number" }),
  shares: bigint("shares", { mode: "number" }),
  updatedAt: updatedAt(),
});

/* ─────────────────────────────────── inbox ─────────────────────────────────── */

export const inboxItems = app.table(
  "inbox_items",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => socialAccounts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<InboxKind>().notNull(),
    /** The network's id of this comment or message. */
    externalId: text("external_id").notNull(),
    /** Groups a conversation: the post id for comments, the chat id for messages. */
    threadId: text("thread_id").notNull(),
    /** For replies: the external id of the item this one answers. */
    parentExternalId: text("parent_external_id"),
    /** Our own published target, when the comment sits under a post we published. */
    targetId: uuid("target_id").references(() => postTargets.id, { onDelete: "set null" }),
    contextTitle: text("context_title"),
    contextUrl: text("context_url"),
    authorId: text("author_id"),
    authorName: text("author_name").notNull(),
    authorAvatarUrl: text("author_avatar_url"),
    body: text("body").notNull(),
    /** `in`: written by someone else. `out`: our own reply. */
    direction: text("direction").$type<"in" | "out">().notNull().default("in"),
    status: text("status").$type<InboxStatus>().notNull().default("open"),
    sentAt: tstz("sent_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("inbox_items_identity_idx").on(t.accountId, t.kind, t.externalId),
    index("inbox_items_workspace_idx").on(t.workspaceId, t.status, t.sentAt),
    index("inbox_items_thread_idx").on(t.accountId, t.threadId, t.sentAt),
  ],
);

/* ──────────────────────────────── bookkeeping ──────────────────────────────── */

/** Small key/value store for the worker: last run times and the tick lock. */
export const jobState = app.table("job_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  updatedAt: updatedAt(),
});

export type User = typeof users.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export type SocialAccount = typeof socialAccounts.$inferSelect;
export type MediaAsset = typeof mediaAssets.$inferSelect;
export type Post = typeof posts.$inferSelect;
export type PostTarget = typeof postTargets.$inferSelect;
export type QueueSlot = typeof queueSlots.$inferSelect;
export type ContentSource = typeof contentSources.$inferSelect;
export type InboxItem = typeof inboxItems.$inferSelect;
