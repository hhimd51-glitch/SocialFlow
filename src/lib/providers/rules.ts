import type { MediaKind, ProviderId, TargetOptions, TikTokPrivacyLevel } from "@/lib/domain";

/**
 * What each network accepts, as plain data plus one pure validation function.
 * No server imports: the composer runs the same checks live in the browser
 * that the server runs again before anything is scheduled.
 *
 * The numbers come from each network's API documentation (links in
 * docs/platforms.md) and were last checked in December 2026.
 */

const MB = 1024 * 1024;

export type ProviderRules = {
  /** Longest caption, in UTF-16 code units (what `string.length` counts). */
  captionMax: number;
  /** Longest text when the post has no media; only where text-only posts exist. */
  textOnlyMax?: number;
  media: Partial<
    Record<
      MediaKind,
      {
        mimes: string[];
        maxBytes: number;
        minDurationMs?: number;
        maxDurationMs?: number;
      }
    >
  >;
  textOnly: boolean;
  maxHashtags?: number;
  maxMentions?: number;
};

export const PROVIDER_RULES: Record<ProviderId, ProviderRules> = {
  tiktok: {
    captionMax: 2200,
    textOnly: false,
    media: {
      // Every creator may post 3 minutes; some 5 or 10. The creator's own limit is
      // checked against creator info when it is known.
      video: {
        mimes: ["video/mp4", "video/quicktime", "video/webm"],
        maxBytes: 4 * 1024 * MB,
        maxDurationMs: 10 * 60_000,
      },
    },
  },
  instagram: {
    captionMax: 2200,
    textOnly: false,
    maxHashtags: 30,
    maxMentions: 20,
    media: {
      video: { mimes: ["video/mp4", "video/quicktime"], maxBytes: 300 * MB, minDurationMs: 3_000, maxDurationMs: 15 * 60_000 },
      image: { mimes: ["image/jpeg"], maxBytes: 8 * MB },
    },
  },
  youtube: {
    // The description limit is 5000 bytes; counting characters keeps Cyrillic text (2 bytes each) safe at 2500.
    captionMax: 2500,
    textOnly: false,
    media: {
      video: { mimes: ["video/mp4", "video/quicktime", "video/webm"], maxBytes: 2 * 1024 * MB },
    },
  },
  telegram: {
    captionMax: 1024,
    textOnlyMax: 4096,
    textOnly: true,
    media: {
      video: { mimes: ["video/mp4", "video/quicktime"], maxBytes: 50 * MB },
      image: { mimes: ["image/jpeg", "image/png", "image/webp"], maxBytes: 10 * MB },
    },
  },
};

export const YOUTUBE_TITLE_MAX = 100;
/** Vertical or square videos up to three minutes are treated as Shorts by YouTube. */
export const YOUTUBE_SHORTS_MAX_MS = 180_000;
export const INSTAGRAM_STORY_VIDEO_MAX_MS = 60_000;
export const INSTAGRAM_STORY_VIDEO_MAX_BYTES = 100 * MB;

export type MediaFacts = {
  kind: MediaKind;
  mime: string;
  sizeBytes: number;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
};

/** What TikTok tells us about the creator right now (creator_info/query). */
export type TikTokCreatorInfo = {
  nickname: string;
  username: string;
  avatarUrl?: string;
  privacyLevelOptions: TikTokPrivacyLevel[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoDurationSec: number;
};

export type IssueLevel = "error" | "warning";

export type ValidationIssue = {
  level: IssueLevel;
  /** Stable code; the UI translates it (dictionary key `issues.<code>`). */
  code:
    | "media_required"
    | "video_required"
    | "media_kind_unsupported"
    | "one_media_only"
    | "format_unsupported"
    | "file_too_large"
    | "video_too_short"
    | "video_too_long"
    | "caption_too_long"
    | "text_required"
    | "too_many_hashtags"
    | "too_many_mentions"
    | "title_required"
    | "title_too_long"
    | "title_invalid_chars"
    | "privacy_required"
    | "privacy_not_allowed"
    | "branded_not_private"
    | "brand_choice_required"
    | "story_needs_media"
    | "youtube_not_short";
  params?: Record<string, string | number>;
};

export function countHashtags(text: string): number {
  return text.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0;
}

export function countMentions(text: string): number {
  return text.match(/(^|[^\p{L}\p{N}_])@[A-Za-z0-9_.]+/gu)?.length ?? 0;
}

/** YouTube needs a title; when none is typed, the first line of the caption is used. */
export function deriveYouTubeTitle(caption: string): string {
  const firstLine = caption.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";
  return firstLine.length > YOUTUBE_TITLE_MAX ? `${firstLine.slice(0, YOUTUBE_TITLE_MAX - 1).trimEnd()}…` : firstLine;
}

export function effectiveYouTubeTitle(options: TargetOptions, caption: string): string {
  return options.title?.trim() || deriveYouTubeTitle(caption);
}

const mb = (bytes: number) => Math.round(bytes / MB);
const seconds = (ms: number) => Math.round(ms / 1000);

export function validateTarget(input: {
  provider: ProviderId;
  caption: string;
  options: TargetOptions;
  media: MediaFacts[];
  /** TikTok only; when omitted the creator-specific checks are skipped. */
  creatorInfo?: TikTokCreatorInfo | null;
}): ValidationIssue[] {
  const { provider, caption, options, media } = input;
  const rules = PROVIDER_RULES[provider];
  const issues: ValidationIssue[] = [];
  const error = (code: ValidationIssue["code"], params?: ValidationIssue["params"]) =>
    issues.push({ level: "error", code, params });
  const warning = (code: ValidationIssue["code"], params?: ValidationIssue["params"]) =>
    issues.push({ level: "warning", code, params });

  /* media */
  if (media.length > 1) error("one_media_only");
  const item = media[0];

  if (!item) {
    // Say exactly what is missing: TikTok and YouTube take video only.
    if (!rules.textOnly) error(rules.media.image ? "media_required" : "video_required");
    else if (caption.trim() === "") error("text_required");
  } else {
    const spec = rules.media[item.kind];
    if (!spec) {
      error("media_kind_unsupported", { kind: item.kind });
    } else {
      if (!spec.mimes.includes(item.mime.toLowerCase())) error("format_unsupported", { mime: item.mime });

      let maxBytes = spec.maxBytes;
      let maxDurationMs = spec.maxDurationMs;
      if (provider === "instagram" && options.format === "story" && item.kind === "video") {
        maxBytes = INSTAGRAM_STORY_VIDEO_MAX_BYTES;
        maxDurationMs = INSTAGRAM_STORY_VIDEO_MAX_MS;
      }
      if (provider === "tiktok" && input.creatorInfo) {
        maxDurationMs = input.creatorInfo.maxVideoDurationSec * 1000;
      }

      if (item.sizeBytes > maxBytes) error("file_too_large", { max: mb(maxBytes) });
      if (item.kind === "video" && item.durationMs != null) {
        if (spec.minDurationMs && item.durationMs < spec.minDurationMs) {
          error("video_too_short", { min: seconds(spec.minDurationMs) });
        }
        if (maxDurationMs && item.durationMs > maxDurationMs) {
          error("video_too_long", { max: seconds(maxDurationMs) });
        }
      }
    }
  }

  /* text */
  const limit = !item && rules.textOnlyMax ? rules.textOnlyMax : rules.captionMax;
  // Instagram stories carry no caption at all, so its length is irrelevant there.
  const captionApplies = !(provider === "instagram" && options.format === "story");
  if (captionApplies && caption.length > limit) error("caption_too_long", { max: limit, length: caption.length });
  if (captionApplies && rules.maxHashtags && countHashtags(caption) > rules.maxHashtags) {
    error("too_many_hashtags", { max: rules.maxHashtags });
  }
  if (captionApplies && rules.maxMentions && countMentions(caption) > rules.maxMentions) {
    error("too_many_mentions", { max: rules.maxMentions });
  }

  /* per-network settings */
  if (provider === "tiktok") {
    if (!options.privacyLevel) {
      error("privacy_required");
    } else if (input.creatorInfo && !input.creatorInfo.privacyLevelOptions.includes(options.privacyLevel)) {
      error("privacy_not_allowed");
    }
    if (options.brandContent && options.privacyLevel === "SELF_ONLY") error("branded_not_private");
  }

  if (provider === "youtube") {
    const title = effectiveYouTubeTitle(options, caption);
    if (title === "") error("title_required");
    else if (title.length > YOUTUBE_TITLE_MAX) error("title_too_long", { max: YOUTUBE_TITLE_MAX });
    else if (/[<>]/.test(title)) error("title_invalid_chars");

    if (item?.kind === "video" && item.durationMs != null) {
      const landscape = item.width != null && item.height != null && item.width > item.height;
      if (item.durationMs > YOUTUBE_SHORTS_MAX_MS || landscape) warning("youtube_not_short");
    }
  }

  if (provider === "instagram" && options.format === "story" && !item) error("story_needs_media");

  return issues;
}

export function hasErrors(issues: ValidationIssue[]): boolean {
  return issues.some((issue) => issue.level === "error");
}

/** Default per-network options for a new target. TikTok deliberately has no default privacy. */
export function defaultOptions(provider: ProviderId, media: MediaFacts[]): TargetOptions {
  switch (provider) {
    case "tiktok":
      // TikTok's posting guidelines: no preselected privacy, interactions off until the creator turns them on.
      return { allowComment: false, allowDuet: false, allowStitch: false };
    case "instagram":
      return { format: media[0]?.kind === "image" ? "post" : "reel", shareToFeed: true };
    case "youtube":
      return { privacy: "public", madeForKids: false };
    case "telegram":
      return {};
  }
}
