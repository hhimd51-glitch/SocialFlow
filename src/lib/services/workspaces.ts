import "server-only";

import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { randomToken, sha256 } from "@/lib/crypto";
import type { Db, DbOrTx } from "@/lib/db";
import {
  mediaAssets,
  users,
  workspaceInvites,
  workspaceMembers,
  workspaces,
  type Workspace,
} from "@/lib/db/schema";
import type { Role } from "@/lib/domain";
import { getStorage } from "@/lib/storage";
import { isValidTimeZone } from "@/lib/time";

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  // Kazakh
  ә: "a", ғ: "g", қ: "q", ң: "n", ө: "o", ұ: "u", ү: "u", һ: "h", і: "i",
};

/** URL-friendly form of a workspace name: transliterated, lowercase, dashes. */
export function slugify(name: string): string {
  const latin = [...name.toLowerCase()].map((ch) => CYRILLIC[ch] ?? ch).join("");
  return latin
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

export type WorkspaceInput = { name: string; timezone: string };
export type WorkspaceInputError = "name_required" | "timezone_invalid";

export function validateWorkspaceInput(input: WorkspaceInput): WorkspaceInputError | null {
  if (input.name.trim().length === 0 || input.name.trim().length > 80) return "name_required";
  if (!isValidTimeZone(input.timezone)) return "timezone_invalid";
  return null;
}

export async function createWorkspace(db: Db, userId: string, input: WorkspaceInput): Promise<Workspace> {
  const name = input.name.trim();
  const base = slugify(name) || "workspace";

  return db.transaction(async (tx) => {
    // Find a free slug: "coffee", then "coffee-2", "coffee-3", …
    let slug = base;
    for (let n = 2; ; n++) {
      const [taken] = await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, slug));
      if (!taken) break;
      slug = `${base}-${n}`;
    }
    const [workspace] = await tx
      .insert(workspaces)
      .values({ name, slug, timezone: input.timezone, createdBy: userId })
      .returning();
    await tx.insert(workspaceMembers).values({ workspaceId: workspace.id, userId, role: "owner" });
    return workspace;
  });
}

export async function listWorkspacesOf(db: DbOrTx, userId: string): Promise<(Workspace & { role: Role })[]> {
  const rows = await db
    .select({ workspace: workspaces, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaces.createdAt));
  return rows.map((row) => ({ ...row.workspace, role: row.role }));
}

export async function updateWorkspace(db: DbOrTx, workspaceId: string, input: WorkspaceInput): Promise<void> {
  await db
    .update(workspaces)
    .set({ name: input.name.trim(), timezone: input.timezone })
    .where(eq(workspaces.id, workspaceId));
}

/** Deletes the workspace with everything in it, including its stored files. */
export async function deleteWorkspace(db: Db, workspaceId: string): Promise<void> {
  const files = await db
    .select({ storageKey: mediaAssets.storageKey, thumbKey: mediaAssets.thumbKey })
    .from(mediaAssets)
    .where(eq(mediaAssets.workspaceId, workspaceId));
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));

  const keys = files.flatMap((f) => (f.thumbKey ? [f.storageKey, f.thumbKey] : [f.storageKey]));
  try {
    for (let i = 0; i < keys.length; i += 100) await getStorage().remove(keys.slice(i, i + 100));
  } catch (error) {
    console.error("[workspaces] could not remove stored files of a deleted workspace:", error);
  }
}

/* ──────────────────────────────── members ──────────────────────────────── */

export type MemberView = { userId: string; name: string | null; email: string; role: Role; joinedAt: Date };

export async function listMembers(db: DbOrTx, workspaceId: string): Promise<MemberView[]> {
  return db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      role: workspaceMembers.role,
      joinedAt: workspaceMembers.createdAt,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(workspaceMembers.userId, users.id))
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(workspaceMembers.createdAt));
}

async function ownerCount(db: DbOrTx, workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")));
  return Number(row?.count ?? 0);
}

/** A workspace always keeps at least one owner. */
export async function removeMember(db: Db, workspaceId: string, userId: string): Promise<"removed" | "last_owner" | "not_found"> {
  return db.transaction(async (tx) => {
    const [member] = await tx
      .select()
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
    if (!member) return "not_found";
    if (member.role === "owner" && (await ownerCount(tx, workspaceId)) <= 1) return "last_owner";
    await tx
      .delete(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
    return "removed";
  });
}

/* ──────────────────────────────── invites ──────────────────────────────── */

const INVITE_TTL_MS = 7 * 86_400_000;

/** Creates a single-use invite and returns its token. Only the token's hash is stored. */
export async function createInvite(
  db: DbOrTx,
  input: { workspaceId: string; role: Exclude<Role, "owner">; createdBy: string },
): Promise<string> {
  const token = randomToken(24);
  await db.insert(workspaceInvites).values({
    workspaceId: input.workspaceId,
    role: input.role,
    tokenHash: sha256(token),
    createdBy: input.createdBy,
    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
  });
  return token;
}

export async function findInvite(db: DbOrTx, token: string): Promise<{ id: string; role: Role; workspace: Workspace } | null> {
  const [row] = await db
    .select({ id: workspaceInvites.id, role: workspaceInvites.role, workspace: workspaces })
    .from(workspaceInvites)
    .innerJoin(workspaces, eq(workspaceInvites.workspaceId, workspaces.id))
    .where(
      and(
        eq(workspaceInvites.tokenHash, sha256(token)),
        isNull(workspaceInvites.acceptedAt),
        gt(workspaceInvites.expiresAt, new Date()),
      ),
    );
  return row ?? null;
}

/** Joins the workspace. Someone who is already a member keeps their current role. */
export async function acceptInvite(db: Db, token: string, userId: string): Promise<Workspace | null> {
  return db.transaction(async (tx) => {
    const invite = await findInvite(tx, token);
    if (!invite) return null;
    // Claim the invite first; if two people race, only one update matches.
    const claimed = await tx
      .update(workspaceInvites)
      .set({ acceptedAt: new Date(), acceptedBy: userId })
      .where(and(eq(workspaceInvites.id, invite.id), isNull(workspaceInvites.acceptedAt)))
      .returning({ id: workspaceInvites.id });
    if (claimed.length === 0) return null;
    await tx
      .insert(workspaceMembers)
      .values({ workspaceId: invite.workspace.id, userId, role: invite.role })
      .onConflictDoNothing();
    return invite.workspace;
  });
}
