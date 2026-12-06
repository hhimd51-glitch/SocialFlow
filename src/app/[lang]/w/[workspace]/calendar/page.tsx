import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { ButtonLink } from "@/components/ui/button";
import { LINE_BG, LINE_BORDER, LINE_NAME } from "@/components/ui/line-bullet";
import { EmptyState, PageHeader, Panel } from "@/components/ui/panel";
import { openWorkspace } from "@/lib/auth/page";
import { WEEKDAYS, type Locale } from "@/lib/domain";
import { captionPreview, formatDayLong, formatMonth, formatTime } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { listPosts, type PostView, type TargetView } from "@/lib/services/posts";
import { addLocalDays, instantFromLocal, localDateKey, localParts, monthGrid, shiftMonth } from "@/lib/time";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.calendar") };
}

/** How many posts a day cell lists before folding the rest away. */
const VISIBLE_PER_DAY = 4;

/**
 * One account's part in a post, as a dot in its line colour — the same
 * vocabulary as the day rail: hollow is still to come, solid has gone out.
 */
function TargetDot({ target, label }: { target: TargetView; label: string }) {
  const look = {
    draft: cn("border border-dashed bg-paper", LINE_BORDER[target.provider]),
    scheduled: cn("border-2 bg-paper", LINE_BORDER[target.provider]),
    publishing: "bg-signal ring-1 ring-ink",
    processing: "bg-signal ring-1 ring-ink",
    published: LINE_BG[target.provider],
    // A diamond, so a failure is not mistaken for a publication on the red line.
    failed: "rotate-45 rounded-[1px] bg-bad",
    canceled: "bg-line-strong",
  }[target.status];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn("size-2 shrink-0", target.status !== "failed" && "rounded-full", look)}
    />
  );
}

function PostChip({ post, href, tz, locale, t }: { post: PostView; href: string; tz: string; locale: Locale; t: Translate }) {
  return (
    <Link
      href={href}
      className={cn(
        "flex items-center gap-1.5 rounded-sm px-1 py-0.5 text-sm leading-tight hover:bg-wash-2",
        post.status === "failed" && "text-bad",
        post.status === "canceled" && "text-ink-3 line-through",
      )}
    >
      <span className="numerals shrink-0 text-[1.0625rem] font-semibold">
        {post.scheduledAt ? formatTime(post.scheduledAt, tz, locale) : ""}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        {post.targets.map((target) => (
          <TargetDot
            key={target.id}
            target={target}
            label={`${LINE_NAME[target.provider]}: ${t(`status.target.${target.status}`)}`}
          />
        ))}
      </span>
      <span className="min-w-0 truncate">{captionPreview(post.caption, 60) || t("posts.noCaption")}</span>
    </Link>
  );
}

type Props = Pick<PageProps<"/[lang]/w/[workspace]/calendar">, "params" | "searchParams">;

async function Calendar({ params, searchParams }: Props) {
  const [{ db, workspace, locale, t, base, tz, canEdit }, query] = await Promise.all([openWorkspace(params), searchParams]);
  const now = new Date();
  const today = localParts(now, tz);
  const todayKey = localDateKey(now, tz);

  // ?m=2026-12 picks the month; anything else means the current one.
  const picked = /^(\d{4})-(\d{2})$/.exec(typeof query.m === "string" ? query.m : "");
  const year = picked ? Number(picked[1]) : today.year;
  const month = picked && Number(picked[2]) >= 1 && Number(picked[2]) <= 12 ? Number(picked[2]) : today.month;
  const isCurrent = year === today.year && month === today.month;

  const days = monthGrid(year, month, tz);
  const posts = await listPosts(db, workspace.id, {
    from: days[0].start,
    to: addLocalDays(days[days.length - 1].start, tz, 1),
    order: "schedule",
    limit: 1500,
  });
  const byDay = new Map<string, PostView[]>();
  for (const post of posts) {
    if (!post.scheduledAt) continue;
    const key = localDateKey(post.scheduledAt, tz);
    byDay.set(key, [...(byDay.get(key) ?? []), post]);
  }

  const monthHref = (delta: number) => {
    const target = shiftMonth(year, month, delta);
    return `${base}/calendar?m=${target.year}-${String(target.month).padStart(2, "0")}`;
  };
  const chip = (post: PostView) => (
    <PostChip key={post.id} post={post} href={`${base}/posts/${post.id}`} tz={tz} locale={locale} t={t} />
  );
  const agenda = days.filter((day) => day.inMonth && (byDay.has(day.key) || day.key === todayKey));

  return (
    <>
      <PageHeader
        title={<span className="capitalize">{formatMonth(instantFromLocal(tz, year, month, 1, 12 * 60), tz, locale)}</span>}
        actions={
          <>
            {isCurrent ? null : (
              <ButtonLink href={`${base}/calendar`} variant="ghost">
                {t("calendar.thisMonth")}
              </ButtonLink>
            )}
            <ButtonLink href={monthHref(-1)} size="icon" aria-label={t("calendar.prevMonth")} title={t("calendar.prevMonth")}>
              <ChevronLeft aria-hidden />
            </ButtonLink>
            <ButtonLink href={monthHref(1)} size="icon" aria-label={t("calendar.nextMonth")} title={t("calendar.nextMonth")}>
              <ChevronRight aria-hidden />
            </ButtonLink>
          </>
        }
      />

      {/* Wide screens: the month as a grid. */}
      <Panel className="overflow-hidden max-md:hidden">
        <div className="grid grid-cols-7 border-b border-line bg-wash text-sm font-semibold text-ink-2">
          {WEEKDAYS.map((weekday) => (
            <div key={weekday} className="px-2 py-1.5">
              {t(`weekdays.short.d${weekday}`)}
            </div>
          ))}
        </div>
        {/* The gap shows the container's line colour through, drawing the cell borders. */}
        <div className="grid grid-cols-7 gap-px bg-line">
          {days.map((day) => {
            const items = byDay.get(day.key) ?? [];
            const isToday = day.key === todayKey;
            const upcoming = day.key >= todayKey;
            return (
              <div key={day.key} className={cn("group min-h-28 min-w-0 p-1", day.inMonth ? "bg-paper" : "bg-wash")}>
                <div className="flex h-6 items-center justify-between px-1">
                  <span
                    className={cn(
                      "numerals text-[1.0625rem] leading-none font-semibold",
                      isToday ? "rounded-xs bg-signal px-1 py-0.5 text-ink" : day.inMonth ? "text-ink-2" : "text-ink-3",
                    )}
                    {...(isToday ? { "aria-current": "date" as const } : {})}
                  >
                    {day.day}
                  </span>
                  {canEdit && upcoming ? (
                    <Link
                      href={`${base}/posts/new?date=${day.key}`}
                      aria-label={`${t("calendar.newOnDay")}: ${formatDayLong(day.start, tz, locale)}`}
                      title={t("calendar.newOnDay")}
                      className="grid size-6 place-items-center rounded-sm text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-wash-2 hover:text-ink focus-visible:opacity-100"
                    >
                      <Plus className="size-4" aria-hidden />
                    </Link>
                  ) : null}
                </div>
                <div className="mt-0.5 space-y-px">
                  {items.slice(0, VISIBLE_PER_DAY).map(chip)}
                  {items.length > VISIBLE_PER_DAY ? (
                    <details>
                      <summary className="rounded-sm px-1 py-0.5 text-sm text-ink-3 hover:bg-wash-2 hover:text-ink">
                        {t("calendar.more", { count: items.length - VISIBLE_PER_DAY })}
                      </summary>
                      <div className="space-y-px">{items.slice(VISIBLE_PER_DAY).map(chip)}</div>
                    </details>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </Panel>

      {/* Narrow screens: the same month as a list of its days that have something on. */}
      <Panel className="md:hidden">
        {agenda.length === 0 ? (
          <EmptyState title={t("calendar.monthEmpty")} />
        ) : (
          <ul className="divide-y divide-line">
            {agenda.map((day) => {
              const items = byDay.get(day.key) ?? [];
              return (
                <li key={day.key} className="px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className={cn("text-sm font-semibold first-letter:uppercase", day.key === todayKey && "text-ink")}>
                      {day.key === todayKey ? (
                        <span className="mr-1.5 rounded-xs bg-signal px-1 py-0.5">{t("common.today")}</span>
                      ) : null}
                      {formatDayLong(day.start, tz, locale)}
                    </p>
                    {canEdit && day.key >= todayKey ? (
                      <Link
                        href={`${base}/posts/new?date=${day.key}`}
                        aria-label={`${t("calendar.newOnDay")}: ${formatDayLong(day.start, tz, locale)}`}
                        className="grid size-8 place-items-center rounded-sm text-ink-3 hover:bg-wash-2 hover:text-ink"
                      >
                        <Plus className="size-4" aria-hidden />
                      </Link>
                    ) : null}
                  </div>
                  {items.length === 0 ? (
                    <p className="text-sm text-ink-3">{t("calendar.dayEmpty")}</p>
                  ) : (
                    <div className="mt-1 space-y-0.5">{items.map(chip)}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}

export default function CalendarPage({ params, searchParams }: PageProps<"/[lang]/w/[workspace]/calendar">) {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Calendar params={params} searchParams={searchParams} />
    </Suspense>
  );
}
