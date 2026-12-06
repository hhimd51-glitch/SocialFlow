"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { encodeLocalSession, LOCAL_SESSION_COOKIE, localUserId } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/auth/supabase";
import { appUrl, authMode } from "@/lib/env";
import { fail, localeOf, safeNextPath, type Result } from "./shared";

const credentials = z.object({
  email: z.string().trim().toLowerCase().max(254),
  password: z.string().max(200),
  name: z.string().trim().max(80).optional(),
  locale: z.string(),
  next: z.string().optional(),
});

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Supabase Auth error codes → keys under `auth.errors` in the dictionaries. */
function authErrorCode(error: { code?: string; message?: string }): string {
  switch (error.code) {
    case "invalid_credentials":
      return "invalid_credentials";
    case "email_not_confirmed":
      return "email_not_confirmed";
    case "user_already_exists":
    case "email_exists":
      return "user_already_exists";
    case "weak_password":
      return "weak_password";
    case "email_address_invalid":
    case "validation_failed":
      return "invalid_email";
    case "otp_expired":
      return "link_expired";
    default:
      return "generic";
  }
}

export async function signIn(input: unknown): Promise<Result> {
  const parsed = credentials.safeParse(input);
  if (!parsed.success || authMode() !== "supabase") return fail("generic");
  const { email, password } = parsed.data;
  const locale = localeOf(parsed.data.locale);
  if (!EMAIL.test(email)) return fail("invalid_email");

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return fail(authErrorCode(error));
  redirect(safeNextPath(parsed.data.next, `/${locale}/onboarding`));
}

export async function signUp(input: unknown): Promise<Result<{ checkEmail: boolean }>> {
  const parsed = credentials.safeParse(input);
  if (!parsed.success || authMode() !== "supabase") return fail("generic");
  const { email, password, name } = parsed.data;
  const locale = localeOf(parsed.data.locale);
  if (!EMAIL.test(email)) return fail("invalid_email");
  if (password.length < 8) return fail("weak_password");

  const next = safeNextPath(parsed.data.next, `/${locale}/onboarding`);
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: name ? { full_name: name } : undefined,
      emailRedirectTo: `${appUrl()}/api/auth/callback?next=${encodeURIComponent(next)}`,
    },
  });
  if (error) return fail(authErrorCode(error));
  // With email confirmation on, Supabase answers a repeated sign-up with a user that has no identities.
  if (data.user && data.user.identities?.length === 0) return fail("user_already_exists");
  // "Confirm email" is off in the project: the user is signed in straight away.
  if (data.session) redirect(next);
  return { ok: true, checkEmail: true };
}

/** Local mode only: a passwordless sign-in for trying the app on your own machine. */
export async function signInLocal(input: unknown): Promise<Result> {
  const parsed = credentials.omit({ password: true }).safeParse(input);
  if (!parsed.success || authMode() !== "local") return fail("generic");
  const { email } = parsed.data;
  const locale = localeOf(parsed.data.locale);
  if (!EMAIL.test(email)) return fail("invalid_email");

  const session = encodeLocalSession({
    id: localUserId(email),
    email,
    name: parsed.data.name || email.split("@")[0],
  });
  (await cookies()).set(LOCAL_SESSION_COOKIE, session, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 30 * 86_400,
    secure: appUrl().startsWith("https://"),
  });
  redirect(safeNextPath(parsed.data.next, `/${locale}/onboarding`));
}

export async function signOut(localeInput: unknown): Promise<void> {
  const locale = localeOf(localeInput);
  if (authMode() === "supabase") {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
  } else {
    (await cookies()).delete(LOCAL_SESSION_COOKIE);
  }
  redirect(`/${locale}`);
}
