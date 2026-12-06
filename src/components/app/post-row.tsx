import Link from "next/link";
import { LineBullet } from "@/components/ui/line-bullet";
import { StatusPill } from "@/components/ui/status-pill";
import { Thumb } from "@/components/ui/thumb";
import type { Locale } from "@/lib/domain";
import { captionPreview, formatRelativeDay, formatTime } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import type { PostView, TargetView } from "@/lib/services/posts";
import { cn } from "@/lib/utils";

/** The accounts a post goes to, as line bullets. Cancelled ones are drawn hollow. */
export function TargetBullets({ targets, size = "sm" }: { targets: TargetView[]; size?: "sm" | "md" }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      {targets.map((target) => (
        <LineBullet key={target.id} provider={target.provider} size={size} muted={target.status === "canceled"} />
      ))}
    </span>
  );
}

/** When a post goes out or went out: its scheduled time, else the latest publication. */
export function postMoment(post: PostView): Date | null {
  if (post.scheduledAt) return post.scheduledAt;
  const published = post.targets.map((t) => t.publishedAt?.getTime() ?? 0).filter(Boolean);
  return published.length ? new Date(Math.max(...published)) : null;
}

/**
 * One post as a line of a departure board: the time first, large and
 * condensed, then what it is, where it goes and how it stands.
 */
export function PostRow({
  post,
  href,
  tz,
  locale,
  t,
  now,
}: {
  post: PostView;
  href: string;
  tz: string;
  locale: Locale;
  t: Translate;
  now: Date;
}) {
  const at = postMoment(post);
  const preview = captionPreview(post.caption);
  const words = { today: t("common.today"), tomorrow: t("common.tomorrow"), yesterday: t("common.yesterday") };

  // Laid out by the width of the list it sits in, not of the window: the same
  // row is a full-width line on the posts page and a narrow one on the overview.
  return (
    <Link
      href={href}
      className="grid grid-cols-[4.5rem_auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-2.5 transition-colors hover:bg-wash @2xl:grid-cols-[4.5rem_auto_minmax(0,1fr)_auto_auto]"
    >
      <span>
        <span className={cn("numerals block text-[1.625rem] leading-none font-semibold", !at && "text-ink-3")}>
          {at ? formatTime(at, tz, locale) : "—:—"}
        </span>
        <span className="mt-0.5 block truncate text-xs text-ink-3">
          {at ? formatRelativeDay(at, tz, locale, words, now) : t("posts.noTime")}
        </span>
      </span>
      <Thumb media={post.media[0]} size="row" />
      <span className="min-w-0">
        <span className={cn("block truncate", !preview && "text-ink-3")}>{preview || t("posts.noCaption")}</span>
        {post.origin === "drive" ? <span className="block text-xs text-ink-3">{t("posts.fromDrive")}</span> : null}
      </span>
      <span className="col-span-3 flex items-center justify-between gap-3 @2xl:contents">
        <TargetBullets targets={post.targets} />
        <StatusPill status={post.status}>{t(`status.post.${post.status}`)}</StatusPill>
      </span>
    </Link>
  );
}
