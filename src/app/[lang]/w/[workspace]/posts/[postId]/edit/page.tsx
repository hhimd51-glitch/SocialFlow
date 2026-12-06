import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Composer } from "@/components/app/composer";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { ButtonLink } from "@/components/ui/button";
import { Notice, PageHeader } from "@/components/ui/panel";
import { openWorkspace } from "@/lib/auth/page";
import { getI18n } from "@/lib/i18n/server";
import { composerContext, composerTimes, tiktokCreators } from "@/lib/services/composer";
import { getPost } from "@/lib/services/posts";
import { toDateTimeLocalValue } from "@/lib/time";
import { isUuid } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("composer.titleEdit") };
}

type Params = PageProps<"/[lang]/w/[workspace]/posts/[postId]/edit">["params"];

async function EditPost({ params }: { params: Params }) {
  const [{ db, workspace, slug, locale, t, tz, base }, { postId }] = await Promise.all([
    openWorkspace(params, "editor"),
    params,
  ]);
  const post = isUuid(postId) ? await getPost(db, workspace.id, postId) : null;
  if (!post) notFound();

  // Once any part of a post has gone out (or is going out), its content is history.
  const locked = post.targets.some((target) => ["publishing", "processing", "published"].includes(target.status));
  if (locked) {
    return (
      <>
        <PageHeader title={t("composer.titleEdit")} />
        <Notice tone="warn" className="max-w-3xl text-base">
          {t("composer.errors.post_locked")}
        </Notice>
        <ButtonLink href={`${base}/posts/${post.id}`} className="mt-4">
          {t("common.back")}
        </ButtonLink>
      </>
    );
  }

  const now = new Date();
  const live = post.targets.filter((target) => target.status !== "canceled");
  const [{ accounts, hasSlots }, creators] = await Promise.all([
    composerContext(db, workspace, { locale, t, now, exceptPostId: post.id }),
    tiktokCreators(
      db,
      workspace.id,
      live.map((target) => target.accountId),
    ),
  ]);
  const times = composerTimes(now, tz);
  const keepsTime = post.status === "scheduled" && post.scheduledAt !== null && post.scheduledAt > now;

  return (
    <>
      <PageHeader title={t("composer.titleEdit")} />
      <Composer
        slug={slug}
        timezone={tz}
        accounts={accounts}
        hasSlots={hasSlots}
        initial={{
          postId: post.id,
          caption: post.caption,
          media: post.media[0] ?? null,
          targets: live.map((target) => ({
            accountId: target.accountId,
            captionOverride: target.captionOverride,
            options: target.options,
          })),
          creators,
          when: keepsTime || !hasSlots ? "at" : "queue",
          at: keepsTime ? toDateTimeLocalValue(post.scheduledAt!, tz) : times.at,
          minAt: times.minAt,
        }}
      />
    </>
  );
}

export default function EditPostPage({ params }: PageProps<"/[lang]/w/[workspace]/posts/[postId]/edit">) {
  return (
    <Suspense fallback={<PageSkeleton rows={3} />}>
      <EditPost params={params} />
    </Suspense>
  );
}
