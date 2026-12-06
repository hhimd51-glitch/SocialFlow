import "server-only";

import { sign, verifySignature } from "@/lib/crypto";

/**
 * What an OAuth round trip has to remember between leaving for the network
 * and coming back: the anti-forgery `state`, and where the person started.
 * Kept in a short-lived, signed, http-only cookie.
 */
export type OAuthState = { state: string; slug: string; locale: string };

export const OAUTH_COOKIE_MAX_AGE = 600;

export function oauthCookieName(flow: string): string {
  return `sf_oauth_${flow}`;
}

export function sealOAuthState(data: OAuthState): string {
  const body = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${body}.${sign(`oauth-state:${body}`)}`;
}

export function openOAuthState(value: string | undefined): OAuthState | null {
  if (!value) return null;
  const [body, signature] = value.split(".");
  if (!body || !signature || !verifySignature(`oauth-state:${body}`, signature)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<OAuthState>;
    return typeof data.state === "string" && typeof data.slug === "string" && typeof data.locale === "string"
      ? (data as OAuthState)
      : null;
  } catch {
    return null;
  }
}
