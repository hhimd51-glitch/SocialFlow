import "server-only";

import { env } from "@/lib/env";
import { asNumber, asRecord, asString, formBody, httpError, request, withQuery } from "./http";
import { ProviderError, type FetchLike, type TokenSet } from "./types";

/** Google OAuth 2.0 for web server apps; shared by YouTube and Google Drive. */

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

function credentials() {
  const creds = env.google;
  if (!creds) throw new ProviderError("not_configured", "Google OAuth credentials are not set.");
  return creds;
}

export function googleAuthorizeUrl(params: { scopes: string[]; state: string; redirectUri: string }): string {
  return withQuery(AUTHORIZE_URL, {
    client_id: credentials().clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: params.scopes.join(" "),
    // `offline` + `consent` make Google return a refresh token every time, not only on the first grant.
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: params.state,
  });
}

async function tokenRequest(fetchImpl: FetchLike, params: Record<string, string>): Promise<Record<string, unknown>> {
  const { clientId, clientSecret } = credentials();
  const res = await request(fetchImpl, TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody({ client_id: clientId, client_secret: clientSecret, ...params }),
  });
  const json = asRecord(res.json);
  if (!res.ok) {
    if (res.status >= 500 || res.status === 429) throw httpError("Google", res);
    const code = asString(json.error) ?? "oauth_error";
    // `invalid_grant`: the refresh token was revoked or expired — only a new sign-in helps.
    throw new ProviderError(`google_${code}`, asString(json.error_description) ?? "Google rejected the authorisation.", {
      reauth: true,
      status: res.status,
    });
  }
  return json;
}

function toTokenSet(json: Record<string, unknown>, previous?: TokenSet): TokenSet {
  const accessToken = asString(json.access_token);
  if (!accessToken) throw new ProviderError("google_token_missing", "Google did not return an access token.");
  const now = Date.now();
  const expiresIn = asNumber(json.expires_in) ?? 3600;
  return {
    accessToken,
    refreshToken: asString(json.refresh_token) ?? previous?.refreshToken,
    accessExpiresAt: now + expiresIn * 1000,
    issuedAt: now,
  };
}

export async function googleExchangeCode(
  fetchImpl: FetchLike,
  params: { code: string; redirectUri: string },
): Promise<{ tokens: TokenSet; scopes: string[] }> {
  const json = await tokenRequest(fetchImpl, {
    code: params.code,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
  });
  const tokens = toTokenSet(json);
  if (!tokens.refreshToken) {
    throw new ProviderError(
      "google_refresh_missing",
      "Google did not return a refresh token. Remove the app's access in your Google account and connect again.",
      { reauth: true },
    );
  }
  return { tokens, scopes: (asString(json.scope) ?? "").split(" ").filter(Boolean) };
}

/** New tokens when fewer than five minutes remain on the access token, otherwise null. */
export async function googleRefresh(tokens: TokenSet, fetchImpl: FetchLike): Promise<TokenSet | null> {
  if (tokens.accessExpiresAt && tokens.accessExpiresAt - Date.now() > 5 * 60_000) return null;
  if (!tokens.refreshToken) {
    throw new ProviderError("google_refresh_missing", "Google access has expired. Connect the account again.", {
      reauth: true,
    });
  }
  const json = await tokenRequest(fetchImpl, { refresh_token: tokens.refreshToken, grant_type: "refresh_token" });
  return toTokenSet(json, tokens);
}

/** Google APIs report errors as `{ error: { code, message, errors: [{ reason }] } }`. */
export function googleApiError(service: string, res: { status: number; json: unknown; headers: Headers }): ProviderError {
  const error = asRecord(asRecord(res.json).error);
  const first = asRecord(Array.isArray(error.errors) ? error.errors[0] : undefined);
  const reason = asString(first.reason) ?? asString(error.status) ?? "";
  const message = asString(error.message) ?? `${service} answered with HTTP ${res.status}.`;

  if (res.status === 401) return new ProviderError("google_unauthorized", message, { reauth: true, status: 401 });
  if (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || res.status === 429) {
    return new ProviderError("rate_limited", message, { retryable: true, retryAfterSeconds: 60, status: res.status });
  }
  if (res.status >= 500) return new ProviderError("server_error", message, { retryable: true, status: res.status });
  return new ProviderError(`google_${reason || "request_failed"}`, message, { status: res.status });
}
