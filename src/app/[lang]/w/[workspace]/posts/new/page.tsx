import type { Metadata } from "next";
import { Suspense } from "react";
import { Composer } from "@/components/app/composer";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/ui/panel";
import { openWorkspace } from "@/lib/auth/page";
import { getI18n } from "@/lib/i18n/server";
import { composerContext, composerTimes } from "@/lib/services/composer";
import { getMediaRows, toMediaViews } from "@/lib/services/media";
import { isUuid } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("composer.titleNew") };
}

type Props = Pick<PageProps<"/[lang]/w/[workspace]/posts/new">, "params" | "searchParams">;

async function NewPost({ params, searchParams }: Props) {
  const [{ db, workspace, slug, locale, t, tz }, query] = await Promise.all([openWorkspace(params, "editor"), searchParams]);
  const now = new Date();
  const { accounts, hasSlots } = await composerContext(db, workspace, { locale, t, now });

  // Opened from the media library ("create a post from this file") or from a day in the calendar.
  const [media] = isUuid(query.media) ? await toMediaViews(await getMediaRows(db, workspace.id, [query.media])) : [];
  const date = typeof query.date === "string" ? query.date : undefined;
  const times = composerTimes(now, tz, date);

  return (
    <>
      <PageHeader title={t("composer.titleNew")} />
      <Composer
        slug={slug}
        timezone={tz}
        accounts={accounts}
        hasSlots={hasSlots}
        initial={{
          caption: "",
          media: media?.status === "ready" ? media : null,
          targets: [],
          when: date || !hasSlots ? "at" : "queue",
          ...times,
        }}
      />
    </>
  );
}

export default function NewPostPage({ params, searchParams }: PageProps<"/[lang]/w/[workspace]/posts/new">) {
  return (
    <Suspense fallback={<PageSkeleton rows={3} />}>
      <NewPost params={params} searchParams={searchParams} />
    </Suspense>
  );
}
