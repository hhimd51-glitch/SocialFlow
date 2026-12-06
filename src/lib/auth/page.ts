import "server-only";

import { getDb } from "@/lib/db";
import { DEFAULT_LOCALE, isLocale, roleAtLeast, type Role } from "@/lib/domain";
import { translatorFor } from "@/lib/i18n";
import { requireAccess } from "./access";

export type WorkspaceParams = Promise<{ lang: string; workspace: string }>;

/**
 * What every workspace page starts with: the route's params resolved, the
 * visitor's membership checked, and the few things nearly every page needs.
 *
 * Reads the request (params, the session cookie), so call it from a component
 * that is rendered inside <Suspense>.
 */
export async function openWorkspace(params: WorkspaceParams, minRole: Role = "viewer") {
  const { lang, workspace: slug } = await params;
  const locale = isLocale(lang) ? lang : DEFAULT_LOCALE;
  const access = await requireAccess(locale, slug, minRole);
  return {
    ...access,
    locale,
    slug,
    t: translatorFor(locale),
    db: await getDb(),
    /** URL prefix of the workspace, e.g. `/ru/w/coffee`. */
    base: `/${locale}/w/${slug}`,
    tz: access.workspace.timezone,
    canEdit: roleAtLeast(access.role, "editor"),
    canAdmin: roleAtLeast(access.role, "admin"),
  };
}
