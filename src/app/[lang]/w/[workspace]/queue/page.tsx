import type { Metadata } from "next";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { AddSlotForm, QueueTable, type QueueRow } from "@/components/app/queue-editor";
import { LineBullet } from "@/components/ui/line-bullet";
import { EmptyState, PageHeader, Panel, PanelHeader } from "@/components/ui/panel";
import { openWorkspace, type WorkspaceParams } from "@/lib/auth/page";
import { formatRelativeDay, formatTime } from "@/lib/format";
import { getI18n } from "@/lib/i18n/server";
import { listUsableAccounts } from "@/lib/services/accounts";
import { listSlots, nextSlotsForAccount } from "@/lib/services/queue";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.queue") };
}

/** How many upcoming free slots are looked up per account, and how many moments are listed. */
const PER_ACCOUNT = 8;
const UPCOMING = 8;

async function Queue({ params }: { params: WorkspaceParams }) {
  const { db, workspace, slug, locale, t, tz, canEdit } = await openWorkspace(params);
  const now = new Date();
  const [slots, accounts] = await Promise.all([listSlots(db, workspace.id), listUsableAccounts(db, workspace.id)]);

  /* Fold the slots into timetable rows: one per time of day and scope. */
  const rows = new Map<string, QueueRow>();
  for (const slot of slots) {
    const key = `${slot.minuteOfDay}|${slot.accountId ?? ""}`;
    const row = rows.get(key) ?? { minuteOfDay: slot.minuteOfDay, accountId: slot.accountId, days: {} };
    row.days[slot.weekday] = slot.id;
    rows.set(key, row);
  }
  const order = new Map(accounts.map((account, index) => [account.id, index]));
  const table = [...rows.values()].sort(
    (a, b) =>
      a.minuteOfDay - b.minuteOfDay ||
      (a.accountId ? (order.get(a.accountId) ?? 99) + 1 : 0) - (b.accountId ? (order.get(b.accountId) ?? 99) + 1 : 0),
  );

  /* The next free slots, grouped by moment: which accounts could post then. */
  const active = accounts.filter((account) => account.status === "active");
  const free = await Promise.all(
    active.map((account) =>
      nextSlotsForAccount(db, {
        workspaceId: workspace.id,
        timezone: tz,
        accountId: account.id,
        count: PER_ACCOUNT,
        after: now,
      }),
    ),
  );
  const moments = new Map<number, typeof active>();
  free.forEach((instants, index) => {
    for (const instant of instants) {
      moments.set(instant.getTime(), [...(moments.get(instant.getTime()) ?? []), active[index]]);
    }
  });
  const upcoming = [...moments].sort(([a], [b]) => a - b).slice(0, UPCOMING);
  const words = { today: t("common.today"), tomorrow: t("common.tomorrow"), yesterday: t("common.yesterday") };
  const picker = accounts.map((account) => ({ id: account.id, provider: account.provider, name: account.displayName }));

  return (
    <>
      <PageHeader title={t("queue.title")} lead={t("queue.intro")} />
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-4">
          <Panel>
            <PanelHeader title={t("queue.schedule")} />
            {table.length === 0 ? (
              <EmptyState title={t("queue.empty")} />
            ) : (
              <QueueTable slug={slug} rows={table} accounts={picker} canEdit={canEdit} />
            )}
          </Panel>

          {canEdit ? (
            <Panel>
              <PanelHeader title={t("queue.addTitle")} />
              <div className="px-4 py-3.5">
                <AddSlotForm slug={slug} accounts={picker} />
              </div>
            </Panel>
          ) : null}
        </div>

        <Panel>
          <PanelHeader title={t("queue.upcoming")} />
          {upcoming.length === 0 ? (
            <EmptyState title={t("queue.upcomingEmpty")} className="py-5" />
          ) : (
            <ol className="divide-y divide-line">
              {upcoming.map(([ms, free]) => {
                const instant = new Date(ms);
                return (
                  <li key={ms} className="flex items-center gap-3 px-4 py-2">
                    <span className="w-[4.5rem] shrink-0">
                      <span className="numerals block text-[1.5rem] leading-none font-semibold">
                        {formatTime(instant, tz, locale)}
                      </span>
                      <span className="block text-xs text-ink-3">{formatRelativeDay(instant, tz, locale, words, now)}</span>
                    </span>
                    <span className="flex flex-wrap gap-1">
                      {free.map((account) => (
                        <LineBullet key={account.id} provider={account.provider} size="sm" muted />
                      ))}
                    </span>
                    <span className="ml-auto text-sm text-ink-3">{t("queue.free")}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </Panel>
      </div>
    </>
  );
}

export default function QueuePage({ params }: PageProps<"/[lang]/w/[workspace]/queue">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Queue params={params} />
    </Suspense>
  );
}
