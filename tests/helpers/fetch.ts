import type { FetchLike } from "@/lib/providers/types";

export type RecordedCall = {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Parsed JSON for JSON bodies, an object of fields for forms, byte length for binary bodies. */
  body: unknown;
};

type Reply = {
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
};

type Handler = (call: RecordedCall) => Reply | Promise<Reply>;

/**
 * A scripted stand-in for `fetch`. Routes are matched in order by method and
 * URL substring; every call is recorded so a test can assert on exactly what
 * was sent. An unmatched request fails the test instead of reaching the network.
 */
export function fakeFetch(routes: { method?: string; match: string | RegExp; reply: Reply | Handler }[]) {
  const calls: RecordedCall[] = [];

  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));

    let body: unknown = undefined;
    const raw = init?.body;
    if (typeof raw === "string") {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    } else if (raw instanceof URLSearchParams) {
      body = Object.fromEntries(raw);
    } else if (raw instanceof FormData) {
      const fields: Record<string, unknown> = {};
      raw.forEach((value, key) => (fields[key] = typeof value === "string" ? value : { blob: value.size, type: value.type }));
      body = fields;
    } else if (raw instanceof Uint8Array) {
      body = { bytes: raw.byteLength, first: raw[0], last: raw[raw.byteLength - 1] };
    }

    const call: RecordedCall = { method, url, headers, body };
    calls.push(call);

    const route = routes.find(
      (r) => (!r.method || r.method === method) && (typeof r.match === "string" ? url.includes(r.match) : r.match.test(url)),
    );
    if (!route) throw new Error(`fakeFetch: unexpected ${method} ${url}`);
    const reply = typeof route.reply === "function" ? await route.reply(call) : route.reply;
    const status = reply.status ?? 200;
    const noBody = status === 204 || status === 304 || (reply.json === undefined && status !== 200);
    return new Response(noBody ? null : JSON.stringify(reply.json ?? {}), {
      status: status === 308 ? 200 : status,
      headers: { "content-type": "application/json", ...(reply.headers ?? {}), ...(status === 308 ? { "x-test-status": "308" } : {}) },
    }) as Response;
  };

  return { fetch: withStatusOverride(fetchImpl), calls };
}

/**
 * `new Response()` refuses status 308 without a Location in some runtimes and
 * treats it as a redirect. YouTube uses 308 as "Resume Incomplete", so the fake
 * carries the real status in a header and this wrapper restores it.
 */
function withStatusOverride(inner: FetchLike): FetchLike {
  return async (input, init) => {
    const res = await inner(input, init);
    const forced = res.headers.get("x-test-status");
    if (!forced) return res;
    return new Proxy(res, {
      get(target, prop) {
        if (prop === "status") return Number(forced);
        if (prop === "ok") return false;
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
}

export function zeroReader(calls?: { start: number; end: number }[]) {
  return async (start: number, end: number) => {
    calls?.push({ start, end });
    return new Uint8Array(end - start + 1);
  };
}
