import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/actions/shared";
import { createSupabaseServerClient } from "@/lib/auth/supabase";
import { DEFAULT_LOCALE, isLocale } from "@/lib/domain";
import { authMode } from "@/lib/env";

/**
 * Where the link in Supabase's confirmation email lands.
 *
 * Two shapes are accepted, so the route works with Supabase's default email
 * template and with a custom one:
 *   ?code=…                    the default (PKCE) flow; must be opened in the browser that signed up
 *   ?token_hash=…&type=email   a template that links here directly; works from any device
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const next = safeNextPath(params.get("next"), `/${DEFAULT_LOCALE}/onboarding`);
  const first = next.split("/")[1];
  const locale = isLocale(first) ? first : DEFAULT_LOCALE;
  const to = (path: string) => NextResponse.redirect(new URL(path, request.nextUrl.origin));

  if (authMode() !== "supabase") return to(`/${locale}/login`);

  const supabase = await createSupabaseServerClient();
  const code = params.get("code");
  const tokenHash = params.get("token_hash");
  const type = params.get("type");

  let confirmed = false;
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    confirmed = !error;
  } else if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ type: type as EmailOtpType, token_hash: tokenHash });
    confirmed = !error;
  }

  return to(confirmed ? next : `/${locale}/login?error=link_expired`);
}
