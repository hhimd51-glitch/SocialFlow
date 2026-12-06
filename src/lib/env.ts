import "server-only";

/**
 * Runtime configuration, read lazily so that `next build` works without any
 * environment at all. See .env.example for what each variable does.
 */

function read(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

export const env = {
  get databaseUrl() {
    return read("DATABASE_URL");
  },
  get supabaseUrl() {
    return read("NEXT_PUBLIC_SUPABASE_URL");
  },
  get supabasePublishableKey() {
    return read("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  },
  get supabaseSecretKey() {
    return read("SUPABASE_SECRET_KEY");
  },
  get storageBucket() {
    return read("SUPABASE_STORAGE_BUCKET") ?? "media";
  },
  get encryptionKey() {
    return read("ENCRYPTION_KEY");
  },
  get cronSecret() {
    return read("CRON_SECRET");
  },
  get localDataDir() {
    return read("LOCAL_DATA_DIR") ?? ".data";
  },

  get tiktok() {
    const clientKey = read("TIKTOK_CLIENT_KEY");
    const clientSecret = read("TIKTOK_CLIENT_SECRET");
    return clientKey && clientSecret ? { clientKey, clientSecret } : null;
  },
  get instagram() {
    const appId = read("INSTAGRAM_APP_ID");
    const appSecret = read("INSTAGRAM_APP_SECRET");
    return appId && appSecret ? { appId, appSecret } : null;
  },
  get google() {
    const clientId = read("GOOGLE_CLIENT_ID");
    const clientSecret = read("GOOGLE_CLIENT_SECRET");
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  },
};

export function isSupabaseAuthConfigured(): boolean {
  return Boolean(env.supabaseUrl && env.supabasePublishableKey);
}

/**
 * Local mode runs the whole app with no external services: an embedded
 * Postgres (PGlite) under `.data/`, files on disk and a passwordless demo
 * sign-in. It is on when `LOCAL_MODE=1`, and also by default during
 * `next dev` when neither a database nor Supabase is configured, so a fresh
 * clone starts with just `npm run dev`.
 *
 * It is never implied in a production build: there it must be asked for.
 */
export function isLocalMode(): boolean {
  if (read("LOCAL_MODE") === "1") return true;
  if (read("LOCAL_MODE") === "0") return false;
  return process.env.NODE_ENV !== "production" && !env.databaseUrl && !isSupabaseAuthConfigured();
}

export type AuthMode = "supabase" | "local" | "unconfigured";

export function authMode(): AuthMode {
  if (isSupabaseAuthConfigured()) return "supabase";
  return isLocalMode() ? "local" : "unconfigured";
}

/** Sandbox accounts simulate a network end to end. On in local mode, opt-in elsewhere. */
export function isSandboxEnabled(): boolean {
  const flag = read("ENABLE_SANDBOX");
  if (flag === "1") return true;
  if (flag === "0") return false;
  return isLocalMode();
}

/**
 * Public origin of the app, without a trailing slash. OAuth redirect URIs and
 * webhook URLs are built from it, so it has to match what is registered with
 * each network.
 */
export function appUrl(): string {
  const explicit = read("APP_URL");
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercel = read("VERCEL_PROJECT_PRODUCTION_URL");
  if (vercel) return `https://${vercel}`;
  return `http://localhost:${read("PORT") ?? "3000"}`;
}
