import type { Metadata } from "next";
import { Suspense } from "react";
import { InboxList, RefreshInboxButton } from "@/components/app/inbox-list";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { EmptyState, PageHeader, Panel } from "@/components/ui/panel";
import { TabLinks } from "@/components/ui/tab-links";
import { openWorkspace } from "@/lib/auth/page";
import { formatDayTime } from "@/lib/format";
import { getI18n } from "@/lib/i18n/server";
import { listUsableAccounts } from "@/lib/services/accounts";
import { countOpenInbox, listInbox } from "@/lib/services/inbox";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.inbox") };
}

type Props = Pick<PageProps<"/[lang]/w/[workspace]/inbox">, "params" | "searchParams">;

async function Inbox({ params, searchParams }: Props) {
  const [{ db, workspace, slug, locale, t, base, tz, canEdit }, query] = await Promise.all([
    openWorkspace(params),
    searchParams,
  ]);
  const tab = query.tab === "done" ? "done" : "open";
  const [items, openCount, accounts] = await Promise.all([
    listInbox(db, workspace.id, { status: tab }),
    countOpenInbox(db, workspace.id),
    listUsableAccounts(db, workspace.id),
  ]);

  const now = new Date();
  const words = { today: t("common.today"), tomorrow: t("common.tomorrow"), yesterday: t("common.yesterday") };
  const when = (date: Date) => formatDayTime(date, tz, locale, words, now);
  const networks = new Set(accounts.map((account) => account.provider));

  return (
    <>
      <PageHeader title={t("inbox.title")} actions={canEdit ? <RefreshInboxButton slug={slug} /> : null} />
      <TabLinks
        label={t("inbox.title")}
        current={tab}
        className="mb-4"
        tabs={[
          { id: "open", href: `${base}/inbox`, label: t("inbox.tabs.open"), count: openCount },
          { id: "done", href: `${base}/inbox?tab=done`, label: t("inbox.tabs.done") },
        ]}
      />
      <Panel>
        {items.length === 0 ? (
          <EmptyState title={t(`inbox.empty.${tab}`)} />
        ) : (
          <InboxList
            slug={slug}
            canEdit={canEdit}
            items={items.map((item) => ({
              id: item.id,
              kind: item.kind,
              status: item.status,
              provider: item.provider,
              accountName: item.accountName,
              authorName: item.authorName,
              body: item.body,
              sentAt: when(item.sentAt),
              contextTitle: item.contextTitle,
              contextUrl: item.contextUrl,
              canReply: item.canReply,
              replies: item.replies.map((reply) => ({ id: reply.id, body: reply.body, sentAt: when(reply.sentAt) })),
            }))}
          />
        )}
      </Panel>

      {/* What the inbox cannot show, and why — said once, where it applies. */}
      {networks.has("tiktok") || networks.has("telegram") ? (
        <ul className="mt-4 max-w-[78ch] space-y-1 text-sm text-ink-3">
          {networks.has("tiktok") ? <li>{t("inbox.notes.tiktok")}</li> : null}
          {networks.has("telegram") ? <li>{t("inbox.notes.telegram")}</li> : null}
        </ul>
      ) : null}
    </>
  );
}

export default function InboxPage({ params, searchParams }: PageProps<"/[lang]/w/[workspace]/inbox">) {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Inbox params={params} searchParams={searchParams} />
    </Suspense>
  );
}
