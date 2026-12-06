import "server-only";

import { ProviderError, type FetchLike } from "./types";

const DEFAULT_TIMEOUT_MS = 30_000;

export type HttpResponse = {
  status: number;
  ok: boolean;
  headers: Headers;
  /** Parsed JSON body, or null when the body is empty or not JSON. */
  json: unknown;
  text: string;
};

/**
 * One HTTP call with a timeout. Network failures and timeouts become a
 * retryable ProviderError; HTTP error statuses are returned to the caller,
 * because every network encodes its errors differently.
 */
export async function request(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<HttpResponse> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...rest } = init;
  let res: Response;
  try {
    res = await fetchImpl(url, { ...rest, signal: rest.signal ?? AbortSignal.timeout(timeoutMs) });
  } catch (cause) {
    const timedOut = cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError");
    throw new ProviderError(
      timedOut ? "timeout" : "network_error",
      timedOut ? "The network did not answer in time." : "Could not reach the network.",
      { retryable: true, cause },
    );
  }
  const text = await res.text().catch(() => "");
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, ok: res.ok, headers: res.headers, json, text };
}

export function formBody(params: Record<string, string | undefined>): URLSearchParams {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) body.set(key, value);
  }
  return body;
}

export function withQuery(url: string, params: Record<string, string | number | boolean | undefined>): string {
  const u = new URL(url);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) u.searchParams.set(key, String(value));
  }
  return u.toString();
}

/** `Retry-After` in seconds, when the header carries a number. */
export function retryAfter(headers: Headers): number | undefined {
  const value = Number(headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.min(value, 3600) : undefined;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A generic mapping for statuses no network-specific rule claimed. */
export function httpError(provider: string, res: HttpResponse, fallbackMessage?: string): ProviderError {
  const message = fallbackMessage ?? `${provider} answered with HTTP ${res.status}.`;
  if (res.status === 429) {
    return new ProviderError("rate_limited", message, {
      retryable: true,
      retryAfterSeconds: retryAfter(res.headers) ?? 60,
      status: res.status,
    });
  }
  if (res.status >= 500) return new ProviderError("server_error", message, { retryable: true, status: res.status });
  if (res.status === 401) return new ProviderError("unauthorized", message, { reauth: true, status: res.status });
  return new ProviderError("request_failed", message, { status: res.status });
}
