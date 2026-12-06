import type { Upload as TusUpload } from "tus-js-client";
import { beginUploadAction, completeUploadAction } from "@/lib/actions/media";
import type { MediaView } from "@/lib/services/media";
import type { UploadTicket } from "@/lib/storage";

/**
 * Browser-side upload: the file goes from the browser straight to storage
 * with a signed ticket, never through the app server. Before sending, the
 * browser reads what it can from the file — dimensions, duration, a poster
 * frame — because that is cheaper here than transcoding on a server.
 */

export const ACCEPTED_TYPES = ["video/mp4", "video/quicktime", "video/webm", "image/jpeg", "image/png", "image/webp"];
export const ACCEPT_ATTRIBUTE = ACCEPTED_TYPES.join(",");

export const MAX_UPLOAD_MB = (() => {
  const mb = Number(process.env.NEXT_PUBLIC_MAX_UPLOAD_MB);
  return Number.isFinite(mb) && mb > 0 ? mb : 512;
})();

const BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** Browsers sometimes report no type for a file; fall back to its extension. */
export function mimeOf(file: File): string {
  if (file.type) return file.type.toLowerCase();
  return BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "";
}

type Probe = { durationMs?: number; width?: number; height?: number; thumb?: Blob };

const THUMB_SIDE = 480;

function toJpeg(source: CanvasImageSource, width: number, height: number): Promise<Blob | undefined> {
  const scale = Math.min(1, THUMB_SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) return Promise.resolve(undefined);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? undefined), "image/jpeg", 0.8));
}

async function probeImage(file: File): Promise<Probe> {
  try {
    const bitmap = await createImageBitmap(file);
    const probe = { width: bitmap.width, height: bitmap.height, thumb: await toJpeg(bitmap, bitmap.width, bitmap.height) };
    bitmap.close();
    return probe;
  } catch {
    return {};
  }
}

function probeVideo(file: File): Promise<Probe> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    const probe: Probe = {};
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      video.removeAttribute("src");
      video.load();
      resolve(probe);
    };
    // A codec the browser cannot decode (some .mov files) must not hold the upload up.
    const timer = setTimeout(finish, 8000);

    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.onerror = finish;
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration)) probe.durationMs = Math.round(video.duration * 1000);
      probe.width = video.videoWidth || undefined;
      probe.height = video.videoHeight || undefined;
      // A frame a little way in: the very first one is often black.
      video.currentTime = Math.min(1, (video.duration || 0) / 3);
    };
    video.onseeked = async () => {
      if (video.videoWidth) probe.thumb = await toJpeg(video, video.videoWidth, video.videoHeight);
      finish();
    };
    video.src = url;
  });
}

function put(ticket: { url: string; headers: Record<string, string> }, body: Blob, onProgress?: (fraction: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", ticket.url);
    for (const [name, value] of Object.entries(ticket.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`HTTP ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("network"));
    xhr.send(body);
  });
}

async function resumable(
  ticket: Extract<UploadTicket, { method: "tus" }>,
  file: File,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  const { Upload } = await import("tus-js-client");
  return new Promise((resolve, reject) => {
    const upload: TusUpload = new Upload(file, {
      endpoint: ticket.endpoint,
      headers: ticket.headers,
      metadata: ticket.metadata,
      chunkSize: ticket.chunkSize,
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      retryDelays: [0, 3000, 5000, 10000, 20000],
      onError: reject,
      onProgress: (sent, total) => onProgress?.(total ? sent / total : 0),
      onSuccess: () => resolve(),
    });
    upload.start();
  });
}

async function send(ticket: UploadTicket, file: File, onProgress?: (fraction: number) => void): Promise<void> {
  if (ticket.method === "put") return put(ticket, file, onProgress);
  try {
    await resumable(ticket, file, onProgress);
  } catch {
    // The resumable endpoint refused the session: send the file in one request instead.
    await put(ticket.fallback, file, onProgress);
  }
}

export type UploadOutcome =
  | { ok: true; media: MediaView }
  | { ok: false; error: "unsupported_type" | "too_large" | "empty" | "upload_failed" | "forbidden" };

export async function uploadFile(slug: string, file: File, onProgress?: (fraction: number) => void): Promise<UploadOutcome> {
  const mime = mimeOf(file);
  if (!ACCEPTED_TYPES.includes(mime)) return { ok: false, error: "unsupported_type" };
  if (file.size === 0) return { ok: false, error: "empty" };
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return { ok: false, error: "too_large" };

  const probe = mime.startsWith("video/") ? await probeVideo(file) : await probeImage(file);

  const begun = await beginUploadAction(slug, {
    name: file.name,
    mime,
    sizeBytes: file.size,
    durationMs: probe.durationMs ?? null,
    width: probe.width ?? null,
    height: probe.height ?? null,
    withThumb: Boolean(probe.thumb),
  });
  if (!begun.ok) {
    const known = ["unsupported_type", "too_large", "empty", "forbidden"] as const;
    const error = known.find((code) => code === begun.error) ?? "upload_failed";
    return { ok: false, error };
  }

  try {
    await send(begun.upload, file, onProgress);
    if (begun.thumbUpload && probe.thumb) {
      // A missing poster frame is not worth failing the upload over.
      await send(begun.thumbUpload, new File([probe.thumb], "thumb.jpg", { type: "image/jpeg" })).catch(() => {});
    }
  } catch {
    return { ok: false, error: "upload_failed" };
  }

  const done = await completeUploadAction(slug, begun.mediaId);
  return done.ok ? { ok: true, media: done.media } : { ok: false, error: "upload_failed" };
}
