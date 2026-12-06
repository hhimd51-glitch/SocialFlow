import "server-only";

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { sign, verifySignature } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import type { MediaStorage } from "./index";

/**
 * Local-mode storage: files under `<data dir>/storage`, served by
 * /api/storage/[...key] with HMAC-signed, expiring URLs — the same shape as
 * the signed URLs of a real object store, so the rest of the app cannot tell
 * the difference.
 */

export type LocalAccess = "GET" | "PUT";

export function localRoot(dataDir: string): string {
  return path.resolve(dataDir, "storage");
}

/** Resolve a key inside the root, refusing anything that would escape it. */
export function resolveLocalPath(dataDir: string, key: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(key) || key.includes("..")) return null;
  const root = localRoot(dataDir);
  const full = path.resolve(root, key);
  return full.startsWith(root + path.sep) ? full : null;
}

export function signLocalAccess(method: LocalAccess, key: string, expiresAt: number): string {
  return sign(`${method}\n${key}\n${expiresAt}`);
}

export function verifyLocalAccess(method: LocalAccess, key: string, expiresAt: number, signature: string): boolean {
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  return verifySignature(`${method}\n${key}\n${expiresAt}`, signature);
}

function accessUrl(method: LocalAccess, key: string, ttlSeconds: number, absolute: boolean): string {
  const expiresAt = Date.now() + ttlSeconds * 1000;
  const query = `e=${expiresAt}&s=${signLocalAccess(method, key, expiresAt)}`;
  const pathname = `/api/storage/${key.split("/").map(encodeURIComponent).join("/")}`;
  return `${absolute ? appUrl() : ""}${pathname}?${query}`;
}

export function createLocalStorage(dataDir: string): MediaStorage {
  const fileFor = (key: string): string => {
    const full = resolveLocalPath(dataDir, key);
    if (!full) throw new Error(`Storage: invalid key ${JSON.stringify(key)}`);
    return full;
  };

  return {
    kind: "local",

    async createUpload(key, file) {
      fileFor(key);
      // Relative, so the browser sends it to whichever origin it is on.
      return { method: "put", url: accessUrl("PUT", key, 2 * 3600, false), headers: { "content-type": file.contentType } };
    },

    async signedUrl(key, ttlSeconds) {
      fileFor(key);
      return accessUrl("GET", key, ttlSeconds, true);
    },

    async signedUrls(keys, ttlSeconds) {
      // For the app's own pages: relative, so they work on whatever host and port the app is opened at.
      return new Map(keys.map((key) => [key, accessUrl("GET", key, ttlSeconds, false)]));
    },

    async readRange(key, start, end) {
      // The path is decided at run time; the comment keeps the bundler from tracing the whole project for it.
      const handle = await fsp.open(/* turbopackIgnore: true */ fileFor(key), "r");
      try {
        const length = end - start + 1;
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, start);
        return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
      } finally {
        await handle.close();
      }
    },

    async write(key, body) {
      const file = fileFor(key);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      if (body instanceof Uint8Array) {
        await fsp.writeFile(file, body);
      } else {
        await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), fs.createWriteStream(file));
      }
    },

    async stat(key) {
      try {
        const s = await fsp.stat(/* turbopackIgnore: true */ fileFor(key));
        return { sizeBytes: s.size };
      } catch {
        return null;
      }
    },

    async remove(keys) {
      await Promise.all(keys.map((key) => fsp.rm(fileFor(key), { force: true })));
    },
  };
}
