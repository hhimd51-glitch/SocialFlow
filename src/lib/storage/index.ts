import "server-only";

import { env, isLocalMode } from "@/lib/env";
import { createLocalStorage } from "./local";
import { createSupabaseStorage } from "./supabase";

/**
 * How the browser should send a file. `put` is a single request with upload
 * progress; `tus` is a resumable upload for large files, with a `put` ticket
 * to fall back on when the resumable endpoint refuses the session.
 */
export type UploadTicket =
  | { method: "put"; url: string; headers: Record<string, string> }
  | {
      method: "tus";
      endpoint: string;
      headers: Record<string, string>;
      metadata: Record<string, string>;
      chunkSize: number;
      fallback: { url: string; headers: Record<string, string> };
    };

export interface MediaStorage {
  readonly kind: "supabase" | "local";
  createUpload(key: string, file: { contentType: string; sizeBytes: number }): Promise<UploadTicket>;
  /** A time-limited URL that anyone holding it can GET — including the social networks' fetchers. */
  signedUrl(key: string, ttlSeconds: number): Promise<string>;
  /** The same for many files at once, for showing them in the app's own pages (thumbnails, previews). */
  signedUrls(keys: string[], ttlSeconds: number): Promise<Map<string, string>>;
  /** Bytes `start…end` inclusive. */
  readRange(key: string, start: number, end: number): Promise<Uint8Array>;
  write(key: string, body: Uint8Array | ReadableStream<Uint8Array>, opts: { contentType: string }): Promise<void>;
  stat(key: string): Promise<{ sizeBytes: number } | null>;
  remove(keys: string[]): Promise<void>;
}

let cached: MediaStorage | undefined;

export function getStorage(): MediaStorage {
  if (cached) return cached;
  if (env.supabaseUrl && env.supabaseSecretKey) {
    cached = createSupabaseStorage({
      url: env.supabaseUrl,
      secretKey: env.supabaseSecretKey,
      publishableKey: env.supabasePublishableKey,
      bucket: env.storageBucket,
    });
  } else if (isLocalMode()) {
    cached = createLocalStorage(env.localDataDir);
  } else {
    throw new Error(
      "File storage is not configured: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY, or LOCAL_MODE=1.",
    );
  }
  return cached;
}

export function setStorageForTesting(storage: MediaStorage | undefined): void {
  cached = storage;
}

const EXTENSIONS: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export function extensionFor(mime: string, fallbackName?: string): string {
  const known = EXTENSIONS[mime.toLowerCase()];
  if (known) return known;
  const fromName = fallbackName?.split(".").pop()?.toLowerCase();
  return fromName && /^[a-z0-9]{1,5}$/.test(fromName) ? fromName : "bin";
}

/** Object keys are `<workspace>/<kind>/<id>.<ext>`; nothing user-typed ends up in a path. */
export function mediaKey(workspaceId: string, mediaId: string, mime: string, originalName?: string): string {
  return `${workspaceId}/media/${mediaId}.${extensionFor(mime, originalName)}`;
}

export function thumbKey(workspaceId: string, mediaId: string): string {
  return `${workspaceId}/thumbs/${mediaId}.jpg`;
}
