import type { Metadata } from "next";
import { Suspense } from "react";
import { LanguageSwitch } from "@/components/app/language-switch";
import { PageSkeleton } from "@/components/app/page-skeleton";
import {
  DeleteWorkspaceButton,
  InviteForm,
  RemoveMemberButton,
  WorkspaceSettingsForm,
} from "@/components/app/settings-forms";
import { PageHeader, Panel, PanelHeader } from "@/components/ui/panel";
import { openWorkspace, type WorkspaceParams } from "@/lib/auth/page";
import { getI18n } from "@/lib/i18n/server";
import { listMembers } from "@/lib/services/workspaces";
import { listTimeZones } from "@/lib/timezones";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.settings") };
}

async function Settings({ params }: { params: WorkspaceParams }) {
  const { db, workspace, user, role, slug, t, canAdmin } = await openWorkspace(params);
  const members = await listMembers(db, workspace.id);
  const owners = members.filter((member) => member.role === "owner").length;

  return (
    <>
      <PageHeader title={t("settings.title")} />
      <div className="space-y-4">
        <Panel>
          <PanelHeader title={t("settings.workspace")} />
          <div className="px-4 py-4">
            <WorkspaceSettingsForm
              slug={slug}
              name={workspace.name}
              timezone={workspace.timezone}
              zones={listTimeZones()}
              canAdmin={canAdmin}
            />
          </div>
        </Panel>

        <Panel>
          <PanelHeader title={t("settings.members")} />
          <ul className="divide-y divide-line">
            {members.map((member) => {
              const self = member.userId === user.id;
              const name = member.name?.trim() || member.email;
              // An admin may remove anyone but an owner; anyone may leave, except the last owner.
              const removable =
                (self && !(member.role === "owner" && owners <= 1)) ||
                (!self && canAdmin && (member.role !== "owner" || role === "owner"));
              return (
                <li key={member.userId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="truncate font-semibold">
                      {name}
                      {self ? <span className="ml-2 text-sm font-normal text-ink-3">{t("settings.you")}</span> : null}
                    </p>
                    {member.name ? <p className="truncate text-sm text-ink-3">{member.email}</p> : null}
                  </div>
                  <span className="text-ink-2">{t(`settings.roles.${member.role}`)}</span>
                  {removable ? <RemoveMemberButton slug={slug} userId={member.userId} name={name} self={self} /> : null}
                </li>
              );
            })}
          </ul>
        </Panel>

        {canAdmin ? (
          <Panel>
            <PanelHeader title={t("settings.invite")} />
            <div className="px-4 py-4">
              <InviteForm slug={slug} />
            </div>
          </Panel>
        ) : null}

        <Panel>
          <PanelHeader title={t("common.language")} />
          <div className="px-4 py-3.5">
            <LanguageSwitch />
          </div>
        </Panel>

        {role === "owner" ? (
          <Panel>
            <PanelHeader title={t("settings.danger")} />
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4">
              <p className="max-w-[60ch] text-ink-2">{t("settings.deleteHint")}</p>
              <DeleteWorkspaceButton slug={slug} name={workspace.name} />
            </div>
          </Panel>
        ) : null}
      </div>
    </>
  );
}

export default function SettingsPage({ params }: PageProps<"/[lang]/w/[workspace]/settings">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Settings params={params} />
    </Suspense>
  );
}
