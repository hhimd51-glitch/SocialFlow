import type { Metadata } from "next";
import { Suspense } from "react";
import { MediaLibrary } from "@/components/app/media-library";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { UploadButton } from "@/components/app/upload-button";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState, PageHeader, Panel } from "@/components/ui/panel";
import { openWorkspace, type WorkspaceParams } from "@/lib/auth/page";
import { getI18n } from "@/lib/i18n/server";
import { listMedia } from "@/lib/services/media";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.media") };
}

const PAGE_SIZE = 48;

async function Media({ params }: { params: WorkspaceParams }) {
  const { db, workspace, slug, t, base, canEdit } = await openWorkspace(params);
  const items = await listMedia(db, workspace.id, { limit: PAGE_SIZE, withUrls: true });

  return (
    <>
      <PageHeader title={t("media.title")} actions={canEdit ? <UploadButton slug={slug} /> : null} />
      {items.length === 0 ? (
        <Panel>
          <EmptyState
            title={t("media.empty")}
            hint={t("media.emptyHint")}
            action={
              <ButtonLink href={`${base}/sources`} size="sm">
                {t("sources.connect")}
              </ButtonLink>
            }
          />
        </Panel>
      ) : (
        <MediaLibrary slug={slug} initial={items} pageSize={PAGE_SIZE} canEdit={canEdit} />
      )}
    </>
  );
}

export default function MediaPage({ params }: PageProps<"/[lang]/w/[workspace]/media">) {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Media params={params} />
    </Suspense>
  );
}
