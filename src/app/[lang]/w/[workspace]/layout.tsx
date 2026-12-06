import { Suspense } from "react";
import { Sidebar, SidebarSkeleton } from "@/components/app/sidebar";
import { openWorkspace, type WorkspaceParams } from "@/lib/auth/page";
import { countOpenInbox } from "@/lib/services/inbox";
import { listWorkspacesOf } from "@/lib/services/workspaces";

async function SidebarLoader({ params }: { params: WorkspaceParams }) {
  const { db, user, workspace, slug, canEdit } = await openWorkspace(params);
  const [spaces, inboxCount] = await Promise.all([listWorkspacesOf(db, user.id), countOpenInbox(db, workspace.id)]);
  return (
    <Sidebar
      slug={slug}
      workspaceName={workspace.name}
      workspaces={spaces.map((space) => ({ slug: space.slug, name: space.name }))}
      user={{ name: user.name, email: user.email }}
      canEdit={canEdit}
      inboxCount={inboxCount}
    />
  );
}

/**
 * The frame of the app. It renders without waiting for anything: the sidebar
 * and each page read the session behind their own <Suspense>, so the frame is
 * part of the prerendered shell and shows up immediately.
 */
export default function WorkspaceLayout({ children, params }: LayoutProps<"/[lang]/w/[workspace]">) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <Suspense fallback={<SidebarSkeleton />}>
        <SidebarLoader params={params} />
      </Suspense>
      <main className="min-w-0 px-4 pt-6 pb-20 sm:px-8 lg:pt-9">
        <div className="mx-auto w-full max-w-[72rem]">{children}</div>
      </main>
    </div>
  );
}
