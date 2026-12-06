import { createReadStream, createWriteStream } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { NextRequest } from "next/server";
import { env } from "@/lib/env";
import { maxUploadBytes } from "@/lib/services/media";
import { getStorage } from "@/lib/storage";
import { resolveLocalPath, verifyLocalAccess, type LocalAccess } from "@/lib/storage/local";

/**
 * Local mode's stand-in for an object store: serves and accepts the files kept
 * under `<data dir>/storage`. Every request must carry a signature made by
 * src/lib/storage/local.ts, exactly as a signed URL of a real bucket would.
 *
 * With Supabase Storage configured this route answers 404 — files then never
 * pass through the app server.
 */

const TYPES: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

type Context = RouteContext<"/api/storage/[...key]">;

async function locate(request: NextRequest, ctx: Context, method: LocalAccess): Promise<string | Response> {
  let local = false;
  try {
    local = getStorage().kind === "local";
  } catch {
    // Storage is not configured at all.
  }
  if (!local) return new Response("Not found", { status: 404 });

  const key = (await ctx.params).key.join("/");
  const query = request.nextUrl.searchParams;
  if (!verifyLocalAccess(method, key, Number(query.get("e")), query.get("s") ?? "")) {
    return new Response("Forbidden", { status: 403 });
  }
  return resolveLocalPath(env.localDataDir, key) ?? new Response("Bad request", { status: 400 });
}

async function serve(request: NextRequest, ctx: Context, withBody: boolean): Promise<Response> {
  const file = await locate(request, ctx, "GET");
  if (file instanceof Response) return file;

  let size: number;
  try {
    size = (await fsp.stat(file)).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const headers = new Headers({
    "Content-Type": TYPES[path.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
  });

  // Video players and the networks' fetchers ask for byte ranges.
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  let start = 0;
  let end = size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else {
      // "bytes=-500": the last 500 bytes.
      start = Math.max(0, size - Number(range[2]));
    }
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    status = 206;
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  headers.set("Content-Length", String(end - start + 1));

  if (!withBody || size === 0) return new Response(null, { status, headers });
  const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>;
  return new Response(stream, { status, headers });
}

export function GET(request: NextRequest, ctx: Context) {
  return serve(request, ctx, true);
}

export function HEAD(request: NextRequest, ctx: Context) {
  return serve(request, ctx, false);
}

export async function PUT(request: NextRequest, ctx: Context) {
  const file = await locate(request, ctx, "PUT");
  if (file instanceof Response) return file;
  if (!request.body) return new Response("Empty body", { status: 400 });

  const limit = maxUploadBytes();
  let received = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      done(received > limit ? new Error("too_large") : null, chunk);
    },
  });

  await fsp.mkdir(path.dirname(file), { recursive: true });
  try {
    await pipeline(
      Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0]),
      meter,
      createWriteStream(file),
    );
  } catch (error) {
    await fsp.rm(file, { force: true });
    const tooLarge = error instanceof Error && error.message === "too_large";
    return new Response(tooLarge ? "File too large" : "Upload failed", { status: tooLarge ? 413 : 500 });
  }
  return Response.json({ ok: true, sizeBytes: received });
}
