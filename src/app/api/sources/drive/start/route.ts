import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { localeOf } from "@/lib/actions/shared";
import { authorize, ForbiddenError } from "@/lib/auth/access";
import { OAUTH_COOKIE_MAX_AGE, oauthCookieName, sealOAuthState } from "@/lib/auth/oauth-state";
import { randomToken } from "@/lib/crypto";
import { DRIVE_SCOPES } from "@/lib/drive/client";
import { appUrl, env } from "@/lib/env";
import { googleAuthorizeUrl } from "@/lib/providers/google";

/** Sends the person to Google to allow read access to their Drive (for importing videos from a folder). */
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("workspace");
  const locale = localeOf(request.nextUrl.searchParams.get("locale"));
  if (!slug) return new Response("Not found", { status: 404 });

  const to = (path: string) => NextResponse.redirect(new URL(path, request.nextUrl.origin));
  const sources = `/${locale}/w/${encodeURIComponent(slug)}/sources`;

  try {
    await authorize(slug, "admin");
  } catch (error) {
    if (error instanceof ForbiddenError) return to(`/${locale}/login?next=${encodeURIComponent(sources)}`);
    throw error;
  }
  if (!env.google) return to(`${sources}?error=not_configured`);

  const state = randomToken(24);
  (await cookies()).set(oauthCookieName("drive"), sealOAuthState({ state, slug, locale }), {
    httpOnly: true,
    sameSite: "lax",
    secure: appUrl().startsWith("https://"),
    path: "/api/sources",
    maxAge: OAUTH_COOKIE_MAX_AGE,
  });

  return NextResponse.redirect(
    googleAuthorizeUrl({ scopes: DRIVE_SCOPES, state, redirectUri: `${appUrl()}/api/sources/drive/callback` }),
  );
}
