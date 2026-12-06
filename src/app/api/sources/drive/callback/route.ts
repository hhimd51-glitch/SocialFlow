import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authorize, ForbiddenError, type Access } from "@/lib/auth/access";
import { oauthCookieName, openOAuthState } from "@/lib/auth/oauth-state";
import { getDb } from "@/lib/db";
import { createDriveClient } from "@/lib/drive/client";
import { appUrl } from "@/lib/env";
import { ProviderError } from "@/lib/providers";
import { googleExchangeCode } from "@/lib/providers/google";
import { createDriveSource } from "@/lib/services/sources";

export async function GET(request: NextRequest) {
  const to = (path: string) => NextResponse.redirect(new URL(path, request.nextUrl.origin));
  const jar = await cookies();
  const saved = openOAuthState(jar.get(oauthCookieName("drive"))?.value);
  jar.delete({ name: oauthCookieName("drive"), path: "/api/sources" });
  if (!saved) return to("/");

  const sources = `/${saved.locale}/w/${encodeURIComponent(saved.slug)}/sources`;
  const params = request.nextUrl.searchParams;
  if (params.get("error")) return to(`${sources}?error=denied`);
  const code = params.get("code");
  if (!code || params.get("state") !== saved.state) return to(`${sources}?error=state`);

  let access: Access;
  try {
    access = await authorize(saved.slug, "admin");
  } catch (error) {
    if (error instanceof ForbiddenError) return to(`/${saved.locale}/login?next=${encodeURIComponent(sources)}`);
    throw error;
  }

  try {
    const { tokens } = await googleExchangeCode(fetch, { code, redirectUri: `${appUrl()}/api/sources/drive/callback` });
    const accountLabel = await createDriveClient(tokens.accessToken).accountEmail();
    await createDriveSource(await getDb(), {
      workspaceId: access.workspace.id,
      userId: access.user.id,
      tokens,
      accountLabel,
    });
    return to(`${sources}?connected=1`);
  } catch (error) {
    if (!(error instanceof ProviderError)) console.error("[oauth] drive callback:", error);
    const message = error instanceof ProviderError ? error.message : "Unexpected error";
    return to(`${sources}?error=failed&message=${encodeURIComponent(message.slice(0, 200))}`);
  }
}
