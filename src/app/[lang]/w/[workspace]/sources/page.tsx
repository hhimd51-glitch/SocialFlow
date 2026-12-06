import type { Metadata } from "next";
import { Suspense } from "react";
import { FlashToast } from "@/components/app/flash-toast";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { SourceCard } from "@/components/app/source-form";
import { buttonStyles } from "@/components/ui/button";
import { EmptyState, Notice, PageHeader, Panel } from "@/components/ui/panel";
import { openWorkspace } from "@/lib/auth/page";
import { env } from "@/lib/env";
import { formatDayTime } from "@/lib/format";
import { translateDynamic } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { listUsableAccounts } from "@/lib/services/accounts";
import { tiktokCreators } from "@/lib/services/composer";
import { listSources } from "@/lib/services/sources";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("sources.title") };
}

type Props = Pick<PageProps<"/[lang]/w/[workspace]/sources">, "params" | "searchParams">;

async function Sources({ params, searchParams }: Props) {
  const [{ db, workspace, slug, locale, t, tz, canAdmin, canEdit }, query] = await Promise.all([
    openWorkspace(params),
    searchParams,
  ]);
  const [sources, accounts] = await Promise.all([listSources(db, workspace.id), listUsableAccounts(db, workspace.id)]);
  const creators = await tiktokCreators(
    db,
    workspace.id,
    sources.flatMap((source) => source.config.accountIds),
  );
  const now = new Date();
  const words = { today: t("common.today"), tomorrow: t("common.tomorrow"), yesterday: t("common.yesterday") };
  const configured = env.google !== null;

  const connect =
    canAdmin && configured ? (
      // A plain link: it leaves the app for Google's consent screen.
      <a
        href={`/api/sources/drive/start?workspace=${encodeURIComponent(slug)}&locale=${locale}`}
        className={buttonStyles({ variant: sources.length ? "secondary" : "primary" })}
      >
        {t("sources.connect")}
      </a>
    ) : null;

  const flash =
    query.connected !== undefined
      ? { tone: "ok" as const, message: t("sources.connected") }
      : typeof query.error === "string"
        ? {
            tone: "bad" as const,
            message:
              query.error === "not_configured"
                ? t("sources.notConfigured")
                : (translateDynamic(t, `accounts.errors.${query.error}`, {
                    message: typeof query.message === "string" ? query.message : "",
                  }) ?? t("common.error")),
          }
        : null;

  return (
    <>
      {flash ? <FlashToast {...flash} /> : null}
      <PageHeader title={t("sources.title")} lead={t("sources.intro")} actions={sources.length ? connect : null} />

      <div className="space-y-4">
        {!configured ? <Notice tone="warn">{t("sources.notConfigured")}</Notice> : null}

        {sources.length === 0 ? (
          <Panel>
            <EmptyState title={t("sources.empty")} action={connect} />
          </Panel>
        ) : (
          sources.map((source) => (
            <SourceCard
              key={source.id}
              slug={slug}
              canAdmin={canAdmin}
              canEdit={canEdit}
              accounts={accounts.map((account) => ({
                id: account.id,
                provider: account.provider,
                name: account.displayName,
                active: account.status === "active",
              }))}
              source={{
                id: source.id,
                accountLabel: source.accountLabel,
                folderId: source.config.folderId,
                folderName: source.config.folderName,
                accountIds: source.config.accountIds,
                accountOptions: source.config.accountOptions ?? {},
                mode: source.config.mode,
                captionTemplate: source.config.captionTemplate,
                enabled: source.enabled,
                lastSynced: source.lastSyncedAt ? formatDayTime(source.lastSyncedAt, tz, locale, words, now) : null,
                lastError: source.lastError,
                importedCount: source.importedCount,
                creators,
              }}
            />
          ))
        )}
      </div>
    </>
  );
}

export default function SourcesPage({ params, searchParams }: PageProps<"/[lang]/w/[workspace]/sources">) {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Sources params={params} searchParams={searchParams} />
    </Suspense>
  );
}
