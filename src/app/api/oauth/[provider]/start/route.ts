import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { localeOf } from "@/lib/actions/shared";
import { authorize, ForbiddenError } from "@/lib/auth/access";
import { OAUTH_COOKIE_MAX_AGE, oauthCookieName, sealOAuthState } from "@/lib/auth/oauth-state";
import { randomToken } from "@/lib/crypto";
import { isProviderId } from "@/lib/domain";
import { appUrl } from "@/lib/env";
import { getProvider } from "@/lib/providers";

/** Step one of connecting TikTok, Instagram or YouTube: send the person to the network's consent screen. */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/oauth/[provider]/start">) {
  const { provider: id } = await ctx.params;
  const slug = request.nextUrl.searchParams.get("workspace");
  const locale = localeOf(request.nextUrl.searchParams.get("locale"));
  if (!isProviderId(id) || !slug) return new Response("Not found", { status: 404 });

  const to = (path: string) => NextResponse.redirect(new URL(path, request.nextUrl.origin));
  const accounts = `/${locale}/w/${encodeURIComponent(slug)}/accounts`;

  try {
    await authorize(slug, "admin");
  } catch (error) {
    if (error instanceof ForbiddenError) return to(`/${locale}/login?next=${encodeURIComponent(accounts)}`);
    throw error;
  }

  const { connect } = getProvider(id);
  if (connect.kind !== "oauth" || !connect.isConfigured()) return to(`${accounts}?error=not_configured`);

  const state = randomToken(24);
  (await cookies()).set(oauthCookieName(id), sealOAuthState({ state, slug, locale }), {
    httpOnly: true,
    // Lax: the cookie must come back on the top-level redirect from the network.
    sameSite: "lax",
    secure: appUrl().startsWith("https://"),
    path: "/api/oauth",
    maxAge: OAUTH_COOKIE_MAX_AGE,
  });

  // The redirect URI is built from APP_URL: it has to match what is registered with the network.
  return NextResponse.redirect(connect.authorizeUrl({ state, redirectUri: `${appUrl()}/api/oauth/${id}/callback` }));
}
