import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ChartOrTable, ColumnChart, Sparkline } from "@/components/app/charts";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { LINE_VAR, LineBullet } from "@/components/ui/line-bullet";
import { EmptyState, PageHeader, Panel, PanelHeader } from "@/components/ui/panel";
import { TabLinks } from "@/components/ui/tab-links";
import { openWorkspace } from "@/lib/auth/page";
import { captionPreview, formatCount, formatDayShort, formatDelta, formatNumber } from "@/lib/format";
import { getI18n } from "@/lib/i18n/server";
import { getAnalytics } from "@/lib/services/analytics";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.analytics") };
}

const PERIODS = [7, 30, 90] as const;

type Props = Pick<PageProps<"/[lang]/w/[workspace]/analytics">, "params" | "searchParams">;

async function Analytics({ params, searchParams }: Props) {
  const [{ db, workspace, locale, t, base, tz }, query] = await Promise.all([openWorkspace(params), searchParams]);
  const days = PERIODS.find((period) => String(period) === query.days) ?? 30;
  const data = await getAnalytics(db, workspace, days);

  /** "2026-12-06" → "6 дек.": the keys are calendar dates already, so no time zone is involved. */
  const dayLabel = (key: string) => formatDayShort(new Date(`${key}T12:00:00Z`), "UTC", locale);

  const labels = { group: t("analytics.view"), chart: t("analytics.viewChart"), table: t("analytics.viewTable") };
  const hint = t("analytics.chartHint");
  const delta = (value: number | null) =>
    value === null ? null : (
      <span className={cn("font-semibold", value > 0 ? "text-ok" : value < 0 ? "text-bad" : "text-ink-3")}>
        {formatDelta(value, locale)}
      </span>
    );

  const stats = [
    {
      label: t("analytics.followers"),
      value: formatCount(data.totals.followers, locale),
      note: data.totals.followersDelta === null ? null : <>{delta(data.totals.followersDelta)} {t("analytics.change")}</>,
    },
    { label: t("analytics.published"), value: formatNumber(data.totals.published, locale), note: null },
    { label: t("analytics.views"), value: formatCount(data.totals.views, locale), note: null },
    { label: t("analytics.engagement"), value: formatCount(data.totals.engagement, locale), note: null },
  ];

  // A date under roughly every sixth of the columns: enough to read the axis, few enough not to collide.
  const every = Math.max(1, Math.round(data.publishedPerDay.length / 6));
  const columns = data.publishedPerDay.map((day, index) => ({
    label: dayLabel(day.day),
    value: day.count,
    text: t("analytics.publications", { count: day.count }),
    tick: index % every === 0 || index === data.publishedPerDay.length - 1 ? dayLabel(day.day) : undefined,
  }));
  // Never let the last two dates run into each other.
  if (columns.length > every && (columns.length - 1) % every !== 0 && (columns.length - 1) % every < every / 2) {
    columns[columns.length - 1 - ((columns.length - 1) % every)].tick = undefined;
  }

  const numeric = "numerals px-3 py-2 text-right text-[1.0625rem] whitespace-nowrap";

  return (
    <>
      <PageHeader title={t("analytics.title")} />

      {/* One filter row above everything it scopes. */}
      <TabLinks
        label={t("analytics.period")}
        current={String(days)}
        className="mb-4"
        tabs={PERIODS.map((period) => ({
          id: String(period),
          href: period === 30 ? `${base}/analytics` : `${base}/analytics?days=${period}`,
          label: t("analytics.days", { count: period }),
        }))}
      />

      {!data.hasData && data.totals.published === 0 ? (
        <Panel>
          <EmptyState title={t("analytics.empty")} />
        </Panel>
      ) : (
        <div className="space-y-4">
          <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line md:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.label} className="bg-paper px-4 py-3.5">
                <p className="figure figure-stat">{stat.value}</p>
                <p className="mt-1 text-sm text-ink-2">{stat.label}</p>
                {stat.note ? <p className="text-sm text-ink-3">{stat.note}</p> : null}
              </div>
            ))}
          </Panel>

          <ChartOrTable
            title={t("analytics.followersChart")}
            labels={labels}
            chart={
              // One small chart per account, each on its own scale: a channel with 300
              // subscribers and one with 30,000 would flatten each other on a shared axis.
              <ul className="grid gap-px overflow-hidden rounded-b-lg bg-line sm:grid-cols-2 xl:grid-cols-4">
                {data.accounts.map((account) => (
                  <li key={account.id} className="min-w-0 bg-paper px-4 pt-3 pb-4">
                    <p className="flex items-center gap-2">
                      <LineBullet provider={account.provider} size="sm" />
                      <span className="truncate text-sm font-semibold">{account.name}</span>
                    </p>
                    <p className="figure mt-2 text-[2rem]">{formatCount(account.followers, locale)}</p>
                    <p className="text-sm text-ink-3">
                      {account.followersDelta === null ? (
                        t("analytics.noData")
                      ) : (
                        <>
                          {delta(account.followersDelta)} {t("analytics.change")}
                        </>
                      )}
                    </p>
                    <Sparkline
                      className="mx-1 mt-3"
                      color={LINE_VAR[account.provider]}
                      label={t("analytics.followersOf", { name: account.name })}
                      hint={hint}
                      points={data.followerSeries.map((point) => {
                        const value = point.values[account.id] ?? null;
                        return { label: dayLabel(point.day), value, text: value === null ? "—" : formatNumber(value, locale) };
                      })}
                    />
                  </li>
                ))}
              </ul>
            }
            table={
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-paper">
                  <tr className="border-b border-line text-sm text-ink-2">
                    <th scope="col" className="px-4 py-2 text-left font-semibold">
                      {t("analytics.date")}
                    </th>
                    {data.accounts.map((account) => (
                      <th key={account.id} scope="col" className="px-3 py-2 text-right font-semibold">
                        <span className="inline-flex items-center gap-1.5">
                          <LineBullet provider={account.provider} size="sm" />
                          {account.name}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {[...data.followerSeries].reverse().map((point) => (
                    <tr key={point.day}>
                      <th scope="row" className="px-4 py-2 text-left font-normal whitespace-nowrap">
                        {dayLabel(point.day)}
                      </th>
                      {data.accounts.map((account) => {
                        const value = point.values[account.id];
                        return (
                          <td key={account.id} className={numeric}>
                            {value === null || value === undefined ? "—" : formatNumber(value, locale)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            }
          />

          <ChartOrTable
            title={t("analytics.publishedChart")}
            labels={labels}
            chart={
              <div className="px-4 pt-8 pb-3">
                <ColumnChart data={columns} label={t("analytics.publishedChart")} hint={hint} />
              </div>
            }
            table={
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-paper">
                  <tr className="border-b border-line text-sm text-ink-2">
                    <th scope="col" className="px-4 py-2 text-left font-semibold">
                      {t("analytics.date")}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-semibold">
                      {t("analytics.published")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {[...data.publishedPerDay].reverse().map((day) => (
                    <tr key={day.day}>
                      <th scope="row" className="px-4 py-2 text-left font-normal whitespace-nowrap">
                        {dayLabel(day.day)}
                      </th>
                      <td className={numeric}>{day.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            }
          />

          <Panel>
            <PanelHeader title={t("analytics.topPosts")} />
            {data.topPosts.length === 0 ? (
              <EmptyState title={t("analytics.topEmpty")} className="py-5" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[40rem] border-collapse">
                  <thead>
                    <tr className="border-b border-line text-sm text-ink-2">
                      <th scope="col" className="px-4 py-2 text-left font-semibold">
                        {t("analytics.post")}
                      </th>
                      <th scope="col" className="px-3 py-2 text-left font-semibold">
                        {t("analytics.network")}
                      </th>
                      <th scope="col" className="px-3 py-2 text-left font-semibold">
                        {t("analytics.date")}
                      </th>
                      {(["views", "likes", "comments", "shares"] as const).map((name) => (
                        <th key={name} scope="col" className="px-3 py-2 text-right font-semibold">
                          {t(`posts.detail.${name}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.topPosts.map((post) => (
                      <tr key={post.targetId}>
                        {/* Takes whatever width the other columns leave, and truncates within it. */}
                        <td className="w-full max-w-0 px-4 py-2">
                          <Link href={`${base}/posts/${post.postId}`} className="block truncate hover:underline">
                            {captionPreview(post.caption, 80) || t("posts.noCaption")}
                          </Link>
                        </td>
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-2 whitespace-nowrap">
                            <LineBullet provider={post.provider} size="sm" />
                            <span className="max-w-40 truncate">{post.accountName}</span>
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-ink-2">
                          {formatDayShort(post.publishedAt, tz, locale)}
                        </td>
                        {[post.views, post.likes, post.comments, post.shares].map((value, index) => (
                          <td key={index} className={numeric}>
                            {formatCount(value, locale)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* What the numbers cannot show, said where it applies. */}
          <ul className="max-w-[78ch] space-y-1 text-sm text-ink-3">
            {data.accounts.some((account) => account.provider === "telegram") ? <li>{t("analytics.notes.telegram")}</li> : null}
            {data.accounts.some((account) => account.sandbox) ? <li>{t("analytics.notes.sandbox")}</li> : null}
          </ul>
        </div>
      )}
    </>
  );
}

export default function AnalyticsPage({ params, searchParams }: PageProps<"/[lang]/w/[workspace]/analytics">) {
  return (
    <Suspense fallback={<PageSkeleton rows={3} />}>
      <Analytics params={params} searchParams={searchParams} />
    </Suspense>
  );
}
