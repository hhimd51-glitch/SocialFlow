import "server-only";

import { googleApiError } from "@/lib/providers/google";
import { asArray, asNumber, asRecord, asString, request, withQuery } from "@/lib/providers/http";
import { ProviderError, type FetchLike } from "@/lib/providers/types";

/**
 * The slice of the Google Drive API v3 that the import needs: who is
 * connected, what a folder is called, which media files it holds, and their bytes.
 *
 * `drive.readonly` is a *restricted* scope: fine for your own Google Cloud
 * project in testing mode, but a public launch needs Google's verification and
 * a security assessment. See docs/platforms.md.
 */

const API = "https://www.googleapis.com/drive/v3";

export const DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.readonly"];

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdTime: Date;
  durationMs: number | null;
  width: number | null;
  height: number | null;
};

export interface DriveClient {
  accountEmail(): Promise<string>;
  folder(folderId: string): Promise<{ id: string; name: string } | null>;
  /** Every video and image directly inside the folder, oldest first. */
  listMedia(folderId: string, limit?: number): Promise<DriveFile[]>;
  download(fileId: string): Promise<ReadableStream<Uint8Array>>;
}

/** Accepts a folder link (any of Drive's URL shapes) or a bare folder id. */
export function parseFolderId(input: string): string | null {
  const value = input.trim();
  const fromUrl = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(value) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(value);
  if (fromUrl) return fromUrl[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(value) ? value : null;
}

export function createDriveClient(accessToken: string, fetchImpl: FetchLike = fetch): DriveClient {
  const headers = { Authorization: `Bearer ${accessToken}` };

  async function get(path: string, query: Record<string, string | number | boolean>) {
    const res = await request(fetchImpl, withQuery(`${API}${path}`, query), { headers });
    if (!res.ok) throw googleApiError("Google Drive", res);
    return asRecord(res.json);
  }

  return {
    async accountEmail() {
      const about = await get("/about", { fields: "user(emailAddress,displayName)" });
      const user = asRecord(about.user);
      return asString(user.emailAddress) ?? asString(user.displayName) ?? "Google Drive";
    },

    async folder(folderId) {
      try {
        const file = await get(`/files/${encodeURIComponent(folderId)}`, {
          fields: "id,name,mimeType",
          supportsAllDrives: true,
        });
        if (file.mimeType !== "application/vnd.google-apps.folder") return null;
        return { id: asString(file.id) ?? folderId, name: asString(file.name) ?? "Folder" };
      } catch (error) {
        // 404: no such folder, or not shared with the connected account.
        if (error instanceof ProviderError && error.status === 404) return null;
        throw error;
      }
    },

    async listMedia(folderId, limit = 500) {
      const files: DriveFile[] = [];
      let pageToken: string | undefined;
      do {
        const page = await get("/files", {
          q: `'${folderId.replace(/['\\]/g, "")}' in parents and trashed = false and (mimeType contains 'video/' or mimeType contains 'image/')`,
          fields:
            "nextPageToken,files(id,name,mimeType,size,createdTime,videoMediaMetadata(width,height,durationMillis),imageMediaMetadata(width,height))",
          orderBy: "createdTime",
          pageSize: 100,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
          ...(pageToken ? { pageToken } : {}),
        });
        for (const raw of asArray(page.files)) {
          const file = asRecord(raw);
          const id = asString(file.id);
          const createdTime = new Date(asString(file.createdTime) ?? "");
          if (!id || Number.isNaN(createdTime.getTime())) continue;
          const video = asRecord(file.videoMediaMetadata);
          const image = asRecord(file.imageMediaMetadata);
          files.push({
            id,
            name: asString(file.name) ?? id,
            mimeType: asString(file.mimeType) ?? "application/octet-stream",
            sizeBytes: asNumber(file.size) ?? 0,
            createdTime,
            durationMs: asNumber(video.durationMillis) ?? null,
            width: asNumber(video.width) ?? asNumber(image.width) ?? null,
            height: asNumber(video.height) ?? asNumber(image.height) ?? null,
          });
        }
        pageToken = asString(page.nextPageToken);
      } while (pageToken && files.length < limit);
      return files.slice(0, limit);
    },

    async download(fileId) {
      let res: Response;
      try {
        res = await fetchImpl(
          withQuery(`${API}/files/${encodeURIComponent(fileId)}`, { alt: "media", supportsAllDrives: true }),
          { headers },
        );
      } catch (cause) {
        throw new ProviderError("network_error", "Could not reach Google Drive.", { retryable: true, cause });
      }
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => "");
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          // not JSON
        }
        throw googleApiError("Google Drive", { status: res.status, json, headers: res.headers });
      }
      return res.body;
    },
  };
}
