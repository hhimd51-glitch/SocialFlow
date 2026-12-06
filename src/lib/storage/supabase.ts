import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { MediaStorage, UploadTicket } from "./index";

/** Above this size the browser uses a resumable (TUS) upload instead of a single PUT. */
const RESUMABLE_THRESHOLD_BYTES = 48 * 1024 * 1024;
/** Supabase's resumable endpoint requires exactly 6 MB chunks. */
const TUS_CHUNK_BYTES = 6 * 1024 * 1024;

/**
 * Supabase recommends the dedicated storage hostname for resumable uploads:
 * `https://<ref>.supabase.co` → `https://<ref>.storage.supabase.co`.
 * Custom domains and self-hosted instances keep their own origin.
 */
export function resumableEndpoint(supabaseUrl: string): string {
  const url = new URL(supabaseUrl);
  const match = /^([a-z0-9]+)\.supabase\.co$/.exec(url.hostname);
  if (match) url.hostname = `${match[1]}.storage.supabase.co`;
  return `${url.origin}/storage/v1/upload/resumable`;
}

export function createSupabaseStorage(config: {
  url: string;
  secretKey: string;
  publishableKey?: string;
  bucket: string;
}): MediaStorage {
  const client: SupabaseClient = createClient(config.url, config.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const bucket = () => client.storage.from(config.bucket);
  const publicHeaders: Record<string, string> = config.publishableKey ? { apikey: config.publishableKey } : {};

  async function signedUrl(key: string, ttlSeconds: number): Promise<string> {
    const { data, error } = await bucket().createSignedUrl(key, ttlSeconds);
    if (error || !data) throw new Error(`Storage: could not sign ${key}: ${error?.message ?? "no data"}`);
    return data.signedUrl;
  }

  return {
    kind: "supabase",

    async createUpload(key, file): Promise<UploadTicket> {
      const { data, error } = await bucket().createSignedUploadUrl(key, { upsert: true });
      if (error || !data) throw new Error(`Storage: could not start upload: ${error?.message ?? "no data"}`);

      const put = {
        url: data.signedUrl,
        headers: {
          ...publicHeaders,
          "content-type": file.contentType,
          "cache-control": "max-age=3600",
          "x-upsert": "true",
        },
      };
      if (file.sizeBytes <= RESUMABLE_THRESHOLD_BYTES) return { method: "put", ...put };

      return {
        method: "tus",
        endpoint: resumableEndpoint(config.url),
        headers: { ...publicHeaders, "x-signature": data.token, "x-upsert": "true" },
        metadata: {
          bucketName: config.bucket,
          objectName: key,
          contentType: file.contentType,
          cacheControl: "3600",
        },
        chunkSize: TUS_CHUNK_BYTES,
        fallback: put,
      };
    },

    signedUrl,

    async signedUrls(keys, ttlSeconds) {
      const result = new Map<string, string>();
      if (keys.length === 0) return result;
      const { data, error } = await bucket().createSignedUrls(keys, ttlSeconds);
      if (error || !data) throw new Error(`Storage: could not sign URLs: ${error?.message ?? "no data"}`);
      for (const entry of data) {
        if (entry.path && entry.signedUrl) result.set(entry.path, entry.signedUrl);
      }
      return result;
    },

    async readRange(key, start, end) {
      const url = await signedUrl(key, 600);
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
      if (res.status !== 206 && res.status !== 200) {
        throw new Error(`Storage: reading ${key} failed with HTTP ${res.status}`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      // A server that ignores Range answers 200 with the whole object.
      return res.status === 200 ? bytes.subarray(start, end + 1) : bytes;
    },

    async write(key, body, opts) {
      const { error } = await bucket().upload(key, body, {
        contentType: opts.contentType,
        upsert: true,
        ...(body instanceof Uint8Array ? {} : { duplex: "half" as const }),
      });
      if (error) throw new Error(`Storage: writing ${key} failed: ${error.message}`);
    },

    async stat(key) {
      const { data, error } = await bucket().info(key);
      if (error || !data) return null;
      return { sizeBytes: data.size ?? 0 };
    },

    async remove(keys) {
      if (keys.length === 0) return;
      const { error } = await bucket().remove(keys);
      if (error) throw new Error(`Storage: removing files failed: ${error.message}`);
    },
  };
}
