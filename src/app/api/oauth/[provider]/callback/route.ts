import { eq, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authorize, ForbiddenError, type Access } from "@/lib/auth/access";
import { oauthCookieName, openOAuthState } from "@/lib/auth/oauth-state";
import { getDb } from "@/lib/db";
import { socialAccounts } from "@/lib/db/schema";
import { isProviderId } from "@/lib/domain";
import { appUrl } from "@/lib/env";
import { getProvider, ProviderError } from "@/lib/providers";
import { apiContextFor, saveConnectedAccount } from "@/lib/services/accounts";

/** Step two: the network sends the person back with a code, which is exchanged for tokens. */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/oauth/[provider]/callback">) {
  const { provider: id } = await ctx.params;
  if (!isProviderId(id)) return new Response("Not found", { status: 404 });

  const to = (path: string) => NextResponse.redirect(new URL(path, request.nextUrl.origin));
  const jar = await cookies();
  const saved = openOAuthState(jar.get(oauthCookieName(id))?.value);
  jar.delete({ name: oauthCookieName(id), path: "/api/oauth" });
  // No cookie: the link was opened in another browser, or sat for more than ten minutes.
  if (!saved) return to("/");

  const accounts = `/${saved.locale}/w/${encodeURIComponent(saved.slug)}/accounts`;
  const params = request.nextUrl.searchParams;
  if (params.get("error")) return to(`${accounts}?error=denied`);
  const code = params.get("code");
  if (!code || params.get("state") !== saved.state) return to(`${accounts}?error=state`);

  let access: Access;
  try {
    access = await authorize(saved.slug, "admin");
  } catch (error) {
    if (error instanceof ForbiddenError) return to(`/${saved.locale}/login?next=${encodeURIComponent(accounts)}`);
    throw error;
  }

  const provider = getProvider(id);
  if (provider.connect.kind !== "oauth") return to(`${accounts}?error=not_configured`);

  try {
    const db = await getDb();
    const connected = await provider.connect.exchangeCode({
      code,
      redirectUri: `${appUrl()}/api/oauth/${id}/callback`,
      fetch,
    });
    const account = await saveConnectedAccount(db, {
      workspaceId: access.workspace.id,
      userId: access.user.id,
      provider: id,
      connected,
    });
    if (provider.afterConnect) {
      const extra = await provider.afterConnect(await apiContextFor(db, account));
      if (extra) {
        await db
          .update(socialAccounts)
          .set({ meta: sql`${socialAccounts.meta} || ${JSON.stringify(extra)}::jsonb` })
          .where(eq(socialAccounts.id, account.id));
      }
    }
    return to(`${accounts}?connected=${encodeURIComponent(account.displayName)}`);
  } catch (error) {
    if (!(error instanceof ProviderError)) console.error(`[oauth] ${id} callback:`, error);
    const message = error instanceof ProviderError ? error.message : "Unexpected error";
    return to(`${accounts}?error=failed&message=${encodeURIComponent(message.slice(0, 200))}`);
  }
}
