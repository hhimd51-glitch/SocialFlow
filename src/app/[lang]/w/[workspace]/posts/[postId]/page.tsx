import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PostActions, RetryButton } from "@/components/app/post-actions";
import { postMoment } from "@/components/app/post-row";
import { LineBullet } from "@/components/ui/line-bullet";
import { EmptyState, PageHeader, Panel, PanelHeader } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { openWorkspace } from "@/lib/auth/page";
import { captionPreview, formatCount, formatDayTime } from "@/lib/format";
import { translateDynamic } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { getPost, listPostEvents } from "@/lib/services/posts";
import { cn, isUuid } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("posts.detail.title") };
}

type Params = PageProps<"/[lang]/w/[workspace]/posts/[postId]">["params"];

async function Post({ params }: { params: Params }) {
  const [{ db, workspace, slug, locale, t, tz, canEdit }, { postId }] = await Promise.all([openWorkspace(params), params]);
  const post = isUuid(postId) ? await getPost(db, workspace.id, postId) : null;
  if (!post) notFound();
  const events = await listPostEvents(db, post.id);

  const now = new Date();
  const words = { today: t("common.today"), tomorrow: t("common.tomorrow"), yesterday: t("common.yesterday") };
  const when = (date: Date) => formatDayTime(date, tz, locale, words, now);
  const moment = postMoment(post);
  const media = post.media[0];
  const targetById = new Map(post.targets.map((target) => [target.id, target]));

  const sent = post.targets.some((target) => ["publishing", "processing", "published"].includes(target.status));
  const waiting = post.targets.some((target) => target.status === "scheduled");

  const errorText = (code: string | null, message: string | null) =>
    (code ? translateDynamic(t, `publishErrors.${code}`) : null) ?? message ?? t("posts.events.failed");

  return (
    <>
      <PageHeader
        title={captionPreview(post.caption, 48) || t("posts.detail.title")}
        lead={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusPill status={post.status}>{t(`status.post.${post.status}`)}</StatusPill>
            <span>{moment ? when(moment) : t("posts.noTime")}</span>
            {post.origin === "drive" ? <span className="text-ink-3">{t("posts.fromDrive")}</span> : null}
          </span>
        }
        actions={canEdit ? <PostActions slug={slug} postId={post.id} canEditContent={!sent} canCancel={waiting} /> : null}
      />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
        <Panel className="overflow-hidden">
          {media?.url ? (
            media.kind === "video" ? (
              <video
                src={media.url}
                poster={media.thumbUrl ?? undefined}
                controls
                playsInline
                preload="metadata"
                className="aspect-[9/16] max-h-[60svh] w-full bg-ink object-contain lg:max-h-none"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- a signed, short-lived storage URL
              <img src={media.url} alt="" className="max-h-[60svh] w-full bg-ink object-contain lg:max-h-none" />
            )
          ) : (
            <p className="px-4 py-3 text-sm text-ink-3">{t("posts.detail.noMedia")}</p>
          )}
          <p className={cn("border-t border-line px-4 py-3 break-words whitespace-pre-wrap", !post.caption && "text-ink-3")}>
            {post.caption || t("posts.noCaption")}
          </p>
        </Panel>

        <div className="space-y-4">
          <Panel>
            <PanelHeader title={t("posts.detail.targets")} />
            <ul className="divide-y divide-line">
              {post.targets.map((target) => {
                const at = target.publishedAt ?? target.scheduledAt;
                const metrics = target.metrics;
                const numbers = metrics
                  ? ([
                      ["views", metrics.views],
                      ["likes", metrics.likes],
                      ["comments", metrics.comments],
                      ["shares", metrics.shares],
                    ] as const).filter(([, value]) => value !== null)
                  : [];
                return (
                  <li key={target.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <LineBullet provider={target.provider} muted={target.status === "canceled"} />
                      <div className="min-w-0 flex-1 basis-40">
                        <p className="truncate font-semibold">{target.accountName}</p>
                        <p className="text-sm text-ink-3">{at ? when(at) : t("posts.noTime")}</p>
                      </div>
                      <StatusPill status={target.status}>{t(`status.target.${target.status}`)}</StatusPill>
                      {target.externalUrl ? (
                        <a
                          href={target.externalUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm font-semibold underline underline-offset-2"
                        >
                          {t("posts.detail.openOn", { network: t(`providers.${target.provider}`) })}
                          <ExternalLink className="size-3.5" aria-hidden />
                        </a>
                      ) : null}
                      {canEdit && (target.status === "failed" || target.status === "canceled") ? (
                        <RetryButton slug={slug} targetId={target.id} />
                      ) : null}
                    </div>

                    {target.status === "failed" ? (
                      <p className="mt-2 text-sm text-bad">
                        {errorText(target.errorCode, target.errorMessage)}
                        {target.attempts > 1 ? (
                          <span className="text-ink-3"> {t("posts.detail.attempts", { count: target.attempts })}</span>
                        ) : null}
                      </p>
                    ) : null}

                    {numbers.length > 0 ? (
                      <dl className="mt-2.5 flex flex-wrap gap-x-6 gap-y-1">
                        {numbers.map(([name, value]) => (
                          <div key={name}>
                            <dd className="numerals text-[1.375rem] leading-none font-semibold">
                              {formatCount(value, locale)}
                            </dd>
                            <dt className="text-xs text-ink-3">{t(`posts.detail.${name}`)}</dt>
                          </div>
                        ))}
                      </dl>
                    ) : null}

                    {target.captionOverride ? (
                      <div className="mt-2.5 rounded-sm bg-wash px-3 py-2 text-sm">
                        <p className="font-semibold text-ink-3">{t("posts.detail.ownCaption")}</p>
                        <p className="break-words whitespace-pre-wrap">{target.captionOverride}</p>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Panel>

          <Panel>
            <PanelHeader title={t("posts.detail.history")} />
            {events.length === 0 ? (
              <EmptyState title={t("posts.detail.historyEmpty")} className="py-5" />
            ) : (
              <ol className="divide-y divide-line">
                {events.map((event) => {
                  const target = targetById.get(event.targetId);
                  // The worker logs a failure under the network's error code, everything else under an event name.
                  const named = translateDynamic(t, `posts.events.${event.code}`);
                  const failure = named ? null : translateDynamic(t, `publishErrors.${event.code}`);
                  // The raw message is only worth showing when there is no translated sentence for it.
                  const detail = failure ? null : event.message;
                  return (
                    <li key={event.id} className="flex items-start gap-3 px-4 py-2.5">
                      <span className="numerals w-28 shrink-0 pt-px text-[1.0625rem] text-ink-2">{when(event.createdAt)}</span>
                      {target ? <LineBullet provider={target.provider} size="sm" className="mt-0.5" /> : null}
                      <span className="min-w-0">
                        <span className={cn(event.level === "error" && "text-bad")}>
                          {named ?? failure ?? t("posts.events.failed")}
                        </span>
                        {detail ? (
                          /^https?:\/\//.test(detail) ? (
                            <a
                              href={detail}
                              target="_blank"
                              rel="noreferrer"
                              className="block truncate text-sm text-ink-3 underline underline-offset-2"
                            >
                              {detail}
                            </a>
                          ) : (
                            <span className="block text-sm break-words text-ink-3">{detail}</span>
                          )
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

export default function PostPage({ params }: PageProps<"/[lang]/w/[workspace]/posts/[postId]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Post params={params} />
    </Suspense>
  );
}
