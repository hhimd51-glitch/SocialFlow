import { Plus } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PostRow } from "@/components/app/post-row";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState, PageHeader, Panel } from "@/components/ui/panel";
import { TabLinks } from "@/components/ui/tab-links";
import { openWorkspace } from "@/lib/auth/page";
import type { PostStatus } from "@/lib/domain";
import { getI18n } from "@/lib/i18n/server";
import { countPostsByStatus, listPosts, type PostFilter } from "@/lib/services/posts";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.posts") };
}

const TABS = ["all", "scheduled", "published", "draft", "failed"] as const;
type Tab = (typeof TABS)[number];

/** Which posts each tab shows, and in what order: what is coming first, what is done newest first. */
const FILTERS: Record<Tab, { statuses?: PostStatus[]; order: PostFilter["order"] }> = {
  all: { order: "recent" },
  scheduled: { statuses: ["scheduled", "publishing"], order: "schedule" },
  published: { statuses: ["published", "partial"], order: "recent" },
  draft: { statuses: ["draft"], order: "recent" },
  failed: { statuses: ["failed", "partial"], order: "recent" },
};

type Props = Pick<PageProps<"/[lang]/w/[workspace]/posts">, "params" | "searchParams">;

async function Posts({ params, searchParams }: Props) {
  const [{ db, workspace, locale, t, base, tz, canEdit }, query] = await Promise.all([openWorkspace(params), searchParams]);
  const tab: Tab = TABS.find((id) => id === query.tab) ?? "all";
  const now = new Date();

  const [posts, counts] = await Promise.all([
    listPosts(db, workspace.id, { ...FILTERS[tab], limit: 200 }),
    countPostsByStatus(db, workspace.id),
  ]);
  const countOf = (id: Tab) => FILTERS[id].statuses?.reduce((sum, status) => sum + counts[status], 0);

  return (
    <>
      <PageHeader
        title={t("posts.title")}
        actions={
          canEdit ? (
            <ButtonLink href={`${base}/posts/new`} variant="primary">
              <Plus aria-hidden />
              {t("nav.newPost")}
            </ButtonLink>
          ) : null
        }
      />
      <TabLinks
        label={t("posts.title")}
        current={tab}
        className="mb-4"
        tabs={TABS.map((id) => ({
          id,
          href: id === "all" ? `${base}/posts` : `${base}/posts?tab=${id}`,
          label: t(`posts.tabs.${id}`),
          count: countOf(id),
        }))}
      />
      <Panel>
        {posts.length === 0 ? (
          <EmptyState title={t(`posts.empty.${tab}`)} />
        ) : (
          <ul className="@container divide-y divide-line">
            {posts.map((post) => (
              <li key={post.id}>
                <PostRow post={post} href={`${base}/posts/${post.id}`} tz={tz} locale={locale} t={t} now={now} />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

export default function PostsPage({ params, searchParams }: PageProps<"/[lang]/w/[workspace]/posts">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Posts params={params} searchParams={searchParams} />
    </Suspense>
  );
}
