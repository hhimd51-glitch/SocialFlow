import "server-only";

import { eq } from "drizzle-orm";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { cache } from "react";
import { sign, verifySignature } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { users, type User } from "@/lib/db/schema";
import { authMode } from "@/lib/env";
import { createSupabaseServerClient } from "./supabase";

export { localUserId } from "./local-id";

export type SessionUser = { id: string; email: string; name: string | null };

/** Local mode only: a signed cookie naming the user, no password involved. */
export const LOCAL_SESSION_COOKIE = "sf_local_session";

export function encodeLocalSession(user: SessionUser): string {
  const body = Buffer.from(JSON.stringify(user)).toString("base64url");
  return `${body}.${sign(`local-session:${body}`)}`;
}

function decodeLocalSession(value: string | undefined): SessionUser | null {
  if (!value) return null;
  const [body, signature] = value.split(".");
  if (!body || !signature || !verifySignature(`local-session:${body}`, signature)) return null;
  try {
    const user = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionUser;
    return user.id && user.email ? user : null;
  } catch {
    return null;
  }
}

/**
 * Who is making this request, according to the session cookie. Verified, but
 * not yet looked up in our own database — see getCurrentUser().
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  // Everything that follows a session check is per-request work: token expiry
  // is compared with the clock, and pages go on to read "now" and the database.
  // io() keeps all of it out of prerenders, including the ones made for prefetching.
  await io();
  const mode = authMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    // getClaims() checks the token's signature; getSession() alone would trust the cookie.
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims;
    if (!claims?.sub) return null;
    const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
    const name = typeof meta.full_name === "string" ? meta.full_name : typeof meta.name === "string" ? meta.name : null;
    return { id: claims.sub, email: typeof claims.email === "string" ? claims.email : "", name };
  }
  if (mode === "local") {
    return decodeLocalSession((await cookies()).get(LOCAL_SESSION_COOKIE)?.value);
  }
  return null;
});

/** The signed-in user's row in our database, created on their first request. */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const session = await getSessionUser();
  if (!session) return null;
  const db = await getDb();
  const [existing] = await db.select().from(users).where(eq(users.id, session.id));
  if (existing) return existing;

  const [created] = await db
    .insert(users)
    .values({ id: session.id, email: session.email || `${session.id}@users.invalid`, name: session.name })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  // Lost a race with a parallel request that inserted the same user.
  const [again] = await db.select().from(users).where(eq(users.id, session.id));
  return again ?? null;
});
