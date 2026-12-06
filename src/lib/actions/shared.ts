import "server-only";

import { authorize, ForbiddenError, type Access } from "@/lib/auth/access";
import { getDb, type Db } from "@/lib/db";
import { DEFAULT_LOCALE, isLocale, type Locale, type Role } from "@/lib/domain";

/**
 * Server Functions answer with plain data: `{ ok: true, … }` or
 * `{ ok: false, error }`, where `error` is a code the client translates
 * (the language of the page is not available inside a Server Function).
 */
export type Fail = { ok: false; error: string; message?: string };
export type Result<T = object> = ({ ok: true } & T) | Fail;

export function fail(error: string, message?: string): Fail {
  return message ? { ok: false, error, message } : { ok: false, error };
}

/**
 * Checks workspace membership, then runs the action. Every Server Function
 * that touches workspace data starts here — this is the access control.
 */
export async function inWorkspace<T>(
  slug: unknown,
  minRole: Role,
  run: (ctx: { access: Access; db: Db }) => Promise<T>,
): Promise<T | Fail> {
  if (typeof slug !== "string") return fail("forbidden");
  let access: Access;
  try {
    access = await authorize(slug, minRole);
  } catch (error) {
    if (error instanceof ForbiddenError) return fail("forbidden");
    throw error;
  }
  return run({ access, db: await getDb() });
}

export function localeOf(value: unknown): Locale {
  return typeof value === "string" && isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Only same-site paths may be used as a post-login destination. */
export function safeNextPath(next: unknown, fallback: string): string {
  if (typeof next !== "string") return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\") || next.includes("\n")) return fallback;
  return next;
}
