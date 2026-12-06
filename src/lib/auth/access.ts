import "server-only";

import { and, eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getDb } from "@/lib/db";
import { workspaceMembers, workspaces, type User, type Workspace } from "@/lib/db/schema";
import { roleAtLeast, type Locale, type Role } from "@/lib/domain";
import { getCurrentUser } from "./session";

export type Access = { user: User; workspace: Workspace; role: Role };

/**
 * Every workspace page and every Server Function goes through here. The
 * database has no row-level security to fall back on (see schema.ts), so this
 * membership check is the access control.
 */
export const getAccess = cache(async (slug: string): Promise<Access | null> => {
  const user = await getCurrentUser();
  if (!user) return null;
  const db = await getDb();
  const [row] = await db
    .select({ workspace: workspaces, role: workspaceMembers.role })
    .from(workspaces)
    .innerJoin(workspaceMembers, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(and(eq(workspaces.slug, slug), eq(workspaceMembers.userId, user.id)));
  return row ? { user, workspace: row.workspace, role: row.role } : null;
});

/** For pages: sends visitors to sign in, and shows 404 for workspaces they are not a member of. */
export async function requireAccess(locale: Locale, slug: string, minRole: Role = "viewer"): Promise<Access> {
  const user = await getCurrentUser();
  if (!user) redirect(`/${locale}/login`);
  const access = await getAccess(slug);
  if (!access || !roleAtLeast(access.role, minRole)) notFound();
  return access;
}

export class ForbiddenError extends Error {
  constructor() {
    super("forbidden");
    this.name = "ForbiddenError";
  }
}

/** For Server Functions and Route Handlers: throws instead of redirecting. */
export async function authorize(slug: string, minRole: Role = "viewer"): Promise<Access> {
  const access = await getAccess(slug);
  if (!access || !roleAtLeast(access.role, minRole)) throw new ForbiddenError();
  return access;
}
