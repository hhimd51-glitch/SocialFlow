import { Check, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DayRail, type RailLine } from "@/components/app/day-rail";
import { DemoButton } from "@/components/app/demo-button";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PostRow } from "@/components/app/post-row";
import { ButtonLink } from "@/components/ui/button";
import { LineBullet } from "@/components/ui/line-bullet";
import { EmptyState, PageHeader, Panel, PanelHeader } from "@/components/ui/panel";
import { openWorkspace, type WorkspaceParams } from "@/lib/auth/page";
import { isSandboxEnabled } from "@/lib/env";
import { captionPreview, formatDayLong, formatTime } from "@/lib/format";
import { getI18n } from "@/lib/i18n/server";
import { listUsableAccounts } from "@/lib/services/accounts";
import { countOpenInbox } from "@/lib/services/inbox";
import { countPostsByStatus, countPublishedSince, listPosts, listTargetsBetween } from "@/lib/services/posts";
import { listSlots } from "@/lib/services/queue";
import { addLocalDays, localParts, startOfLocalDay } from "@/lib/time";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.overview") };
}

async function Overview({ params }: { params: WorkspaceParams }) {
  const { db, workspace, slug, locale, t, base, tz, canEdit, canAdmin } = await openWorkspace(params);
  const now = new Date();
  const dayStart = startOfLocalDay(now, tz);

  const [accounts, todayTargets, slots, counts, inboxCount, publishedWeek, upcoming, troubled] = await Promise.all([
    listUsableAccounts(db, workspace.id),
    listTargetsBetween(db, workspace.id, dayStart, addLocalDays(dayStart, tz, 1)),
    listSlots(db, workspace.id),
    countPostsByStatus(db, workspace.id),
    countOpenInbox(db, workspace.id),
    countPublishedSince(db, workspace.id, new Date(now.getTime() - 7 * 86_400_000)),
    listPosts(db, workspace.id, { statuses: ["scheduled", "publishing"], order: "schedule", limit: 6 }),
    listPosts(db, workspace.id, { statuses: ["failed", "partial"], order: "recent", limit: 5 }),
  ]);

  /* The day as lines and stops. */
  const today = localParts(now, tz);
  const lines: RailLine[] = accounts.map((account) => {
    const mine = todayTargets.filter((target) => target.accountId === account.id);
    const taken = new Set(mine.map((target) => localParts(target.at, tz).minuteOfDay));
    const free = slots
      .filter((slot) => slot.weekday === today.weekday && (slot.accountId === null || slot.accountId === account.id))
      .map((slot) => slot.minuteOfDay)
      .filter((minute) => minute > today.minuteOfDay && !taken.has(minute));
    return {
      id: account.id,
      provider: account.provider,
      name: account.displayName,
      freeSlots: [...new Set(free)].sort((a, b) => a - b),
      stops: mine.map((target) => ({
        id: target.id,
        minuteOfDay: localParts(target.at, tz).minuteOfDay,
        status: target.status,
        href: `${base}/posts/${target.postId}`,
        label: [
          formatTime(target.at, tz, locale),
          captionPreview(target.caption, 60) || t("posts.noCaption"),
          t(`status.target.${target.status}`),
        ].join(" — "),
      })),
    };
  });

  const totalPosts = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const failedCount = counts.failed + counts.partial;
  const needReauth = accounts.filter((account) => account.status === "needs_reauth");
  const steps = [
    { done: accounts.length > 0, label: t("overview.start.account"), href: `${base}/accounts` },
    { done: slots.length > 0, label: t("overview.start.slots"), href: `${base}/queue` },
    { done: totalPosts > 0, label: t("overview.start.post"), href: `${base}/posts/new` },
  ];
  const gettingStarted = steps.some((step) => !step.done);

  const stats = [
    { value: counts.scheduled + counts.publishing, label: t("overview.stats.scheduled"), href: `${base}/posts?tab=scheduled` },
    { value: publishedWeek, label: t("overview.stats.publishedWeek"), href: `${base}/posts?tab=published` },
    { value: failedCount, label: t("overview.stats.failed"), href: `${base}/posts?tab=failed`, bad: failedCount > 0 },
    { value: inboxCount, label: t("overview.stats.inbox"), href: `${base}/inbox` },
  ];

  return (
    <>
      <PageHeader
        title={workspace.name}
        lead={`${formatDayLong(now, tz, locale)}. ${t("common.timezone", { tz: tz.replaceAll("_", " ") })}`}
        actions={
          canEdit ? (
            <ButtonLink href={`${base}/posts/new`} variant="primary">
              <Plus aria-hidden />
              {t("nav.newPost")}
            </ButtonLink>
          ) : null
        }
      />

      <div className="space-y-4">
        {gettingStarted ? (
          <Panel>
            <PanelHeader title={t("overview.start.title")} />
            <ol className="divide-y divide-line">
              {steps.map((step, index) => (
                <li key={step.href}>
                  <Link href={step.href} className="flex items-center gap-3 px-4 py-3 hover:bg-wash">
                    <span
                      className={cn(
                        "numerals grid size-7 shrink-0 place-items-center rounded-full border text-[15px] font-bold",
                        step.done ? "border-ok bg-ok text-paper" : "border-line-strong text-ink-2",
                      )}
                    >
                      {step.done ? <Check className="size-4" strokeWidth={3} aria-hidden /> : index + 1}
                    </span>
                    <span className={cn("font-semibold", step.done && "text-ink-3 line-through")}>{step.label}</span>
                  </Link>
                </li>
              ))}
            </ol>
            {accounts.length === 0 && canAdmin && isSandboxEnabled() ? (
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-b-lg border-t border-line bg-wash px-4 py-3">
                <div className="min-w-0">
                  <p className="font-semibold">{t("overview.demo.title")}</p>
                  <p className="max-w-[60ch] text-sm text-ink-3">{t("overview.demo.hint")}</p>
                </div>
                <DemoButton slug={slug} />
              </div>
            ) : null}
          </Panel>
        ) : null}

        {/* One board, four readings: the gap between cells shows the panel's line colour as hairlines. */}
        <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line md:grid-cols-4">
          {stats.map((stat) => (
            <Link key={stat.href} href={stat.href} className="bg-paper px-4 py-3.5 transition-colors hover:bg-wash">
              <span className={cn("figure figure-stat block", stat.bad && "text-bad")}>
                {stat.value}
              </span>
              <span className="mt-1 block text-sm text-ink-2">{stat.label}</span>
            </Link>
          ))}
        </Panel>

        {lines.length > 0 ? (
          <Panel>
            <PanelHeader
              title={t("overview.todayRail")}
              aside={
                <Link href={`${base}/calendar`} className="text-sm font-semibold text-ink-2 hover:text-ink">
                  {t("nav.calendar")}
                </Link>
              }
            />
            <div className="px-4 pt-1 pb-3">
              <DayRail lines={lines} nowMinute={today.minuteOfDay} freeSlotLabel={t("overview.slotFree")} />
              {todayTargets.length === 0 ? <p className="pt-1 text-sm text-ink-3">{t("overview.railEmpty")}</p> : null}
            </div>
          </Panel>
        ) : null}

        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
          <Panel>
            <PanelHeader
              title={t("overview.upcoming")}
              aside={
                <Link href={`${base}/posts`} className="text-sm font-semibold text-ink-2 hover:text-ink">
                  {t("overview.allPosts")}
                </Link>
              }
            />
            {upcoming.length === 0 ? (
              <EmptyState title={t("overview.upcomingEmpty")} />
            ) : (
              <ul className="@container divide-y divide-line">
                {upcoming.map((post) => (
                  <li key={post.id}>
                    <PostRow post={post} href={`${base}/posts/${post.id}`} tz={tz} locale={locale} t={t} now={now} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel>
            <PanelHeader title={t("overview.attention")} />
            {troubled.length === 0 && needReauth.length === 0 ? (
              <EmptyState title={t("overview.attentionEmpty")} />
            ) : (
              <ul className="@container divide-y divide-line">
                {needReauth.map((account) => (
                  <li key={account.id}>
                    <Link href={`${base}/accounts`} className="flex items-center gap-3 px-4 py-3 hover:bg-wash">
                      <LineBullet provider={account.provider} />
                      <span className="min-w-0 text-bad">
                        {t("overview.accountNeedsReauth", { name: account.displayName })}
                      </span>
                    </Link>
                  </li>
                ))}
                {troubled.map((post) => (
                  <li key={post.id}>
                    <PostRow post={post} href={`${base}/posts/${post.id}`} tz={tz} locale={locale} t={t} now={now} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

export default function OverviewPage({ params }: PageProps<"/[lang]/w/[workspace]">) {
  return (
    <Suspense fallback={<PageSkeleton rows={3} />}>
      <Overview params={params} />
    </Suspense>
  );
}
