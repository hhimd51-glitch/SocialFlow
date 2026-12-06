"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { roleAtLeast } from "@/lib/domain";
import {
  acceptInvite,
  createInvite,
  createWorkspace,
  deleteWorkspace,
  removeMember,
  updateWorkspace,
  validateWorkspaceInput,
} from "@/lib/services/workspaces";
import { fail, inWorkspace, localeOf, type Result } from "./shared";
import { isUuid } from "@/lib/utils";

const workspaceInput = z.object({ name: z.string().max(200), timezone: z.string().max(100) });

export async function createWorkspaceAction(input: unknown, localeInput: unknown): Promise<Result> {
  const parsed = workspaceInput.safeParse(input);
  if (!parsed.success) return fail("name_required");
  const user = await getCurrentUser();
  const locale = localeOf(localeInput);
  if (!user) redirect(`/${locale}/login`);

  const invalid = validateWorkspaceInput(parsed.data);
  if (invalid) return fail(invalid);
  const workspace = await createWorkspace(await getDb(), user.id, parsed.data);
  redirect(`/${locale}/w/${workspace.slug}`);
}

export async function updateWorkspaceAction(slug: string, input: unknown): Promise<Result> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    const parsed = workspaceInput.safeParse(input);
    if (!parsed.success) return fail("name_required");
    const invalid = validateWorkspaceInput(parsed.data);
    if (invalid) return fail(invalid);
    await updateWorkspace(db, access.workspace.id, parsed.data);
    refresh();
    return { ok: true };
  });
}

export async function deleteWorkspaceAction(slug: string, confirmName: unknown, localeInput: unknown): Promise<Result> {
  const result = await inWorkspace(slug, "owner", async ({ access, db }) => {
    if (typeof confirmName !== "string" || confirmName.trim() !== access.workspace.name) return fail("name_mismatch");
    await deleteWorkspace(db, access.workspace.id);
    return { ok: true as const };
  });
  if (!result.ok) return result;
  redirect(`/${localeOf(localeInput)}/onboarding`);
}

export async function removeMemberAction(slug: string, userId: unknown): Promise<Result<{ left: boolean }>> {
  // Anyone may leave; removing someone else takes an admin.
  return inWorkspace(slug, "viewer", async ({ access, db }) => {
    if (!isUuid(userId)) return fail("notFound");
    const self = userId === access.user.id;
    if (!self && !roleAtLeast(access.role, "admin")) return fail("forbidden");
    const outcome = await removeMember(db, access.workspace.id, userId);
    if (outcome !== "removed") return fail(outcome === "last_owner" ? "last_owner" : "notFound");
    refresh();
    return { ok: true, left: self };
  });
}

export async function createInviteAction(slug: string, role: unknown): Promise<Result<{ token: string }>> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    const parsed = z.enum(["admin", "editor", "viewer"]).safeParse(role);
    if (!parsed.success) return fail("forbidden");
    const token = await createInvite(db, { workspaceId: access.workspace.id, role: parsed.data, createdBy: access.user.id });
    return { ok: true, token };
  });
}

export async function acceptInviteAction(token: unknown, localeInput: unknown): Promise<Result> {
  const locale = localeOf(localeInput);
  if (typeof token !== "string") return fail("invalid");
  const user = await getCurrentUser();
  if (!user) redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/invite/${token}`)}`);
  const workspace = await acceptInvite(await getDb(), token, user.id);
  if (!workspace) return fail("invalid");
  redirect(`/${locale}/w/${workspace.slug}`);
}
