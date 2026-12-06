import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, type Locale } from "@/lib/domain";

/**
 * Runs before every page request and does three small things:
 *
 *  1. adds the language prefix to URLs that lack one (/login → /ru/login);
 *  2. keeps the Supabase session cookie fresh;
 *  3. sends visitors without a session away from the app's private pages.
 *
 * The third is only a courtesy redirect. The real access check happens next to
 * the data, in src/lib/auth/access.ts — every page and Server Function calls it.
 *
 * Deliberately self-contained: no imports from the server-only parts of src/lib.
 */

/** Must match LOCAL_SESSION_COOKIE in src/lib/auth/session.ts. */
const LOCAL_SESSION_COOKIE = "sf_local_session";

function preferredLocale(request: NextRequest): Locale {
  const chosen = request.cookies.get(LOCALE_COOKIE)?.value;
  if (isLocale(chosen)) return chosen;

  const header = request.headers.get("accept-language");
  if (!header) return DEFAULT_LOCALE;
  for (const part of header.split(",")) {
    const language = part.split(";")[0].trim().toLowerCase().split("-")[0];
    if (isLocale(language)) return language;
  }
  // Someone who reads neither supported language is better served by English.
  return "en";
}

/** Pages that need a signed-in user: the workspace itself, onboarding, accepting an invite. */
function isPrivate(pathAfterLocale: string): boolean {
  return /^\/(w|onboarding)(\/|$)/.test(pathAfterLocale);
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const [, first, ...rest] = pathname.split("/");

  if (!isLocale(first)) {
    const url = request.nextUrl.clone();
    url.pathname = `/${preferredLocale(request)}${pathname === "/" ? "" : pathname}`;
    return NextResponse.redirect(url);
  }

  const locale = first;
  const pathAfterLocale = `/${rest.join("/")}`;
  const toLogin = () => {
    const url = request.nextUrl.clone();
    url.pathname = `/${locale}/login`;
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  };

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    // Local mode: a signed cookie, verified later by getSessionUser().
    if (isPrivate(pathAfterLocale) && !request.cookies.has(LOCAL_SESSION_COOKIE)) return toLogin();
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        // A response that carries a session cookie must never be cached and shared.
        Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
      },
    },
  });

  // Do not put code between creating the client and this call: it is what
  // refreshes an expired access token and writes the new cookies.
  const { data } = await supabase.auth.getClaims();

  if (!data?.claims && isPrivate(pathAfterLocale)) {
    const redirect = toLogin();
    // Carry over any cookie changes (a cleared, invalid session for example).
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }
  return response;
}

export const config = {
  matcher: [
    // Everything except API routes, Next.js internals and files with an extension.
    "/((?!api/|_next/|.*\\.[\\w]+$).*)",
  ],
};
