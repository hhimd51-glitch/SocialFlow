import type { NextRequest } from "next/server";
import { sameSecret } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { env, isLocalMode } from "@/lib/env";
import { runTick } from "@/lib/worker/tick";

/**
 * The worker's heartbeat. Something has to call this about once a minute:
 * Vercel Cron (Pro plan), Supabase's pg_cron, any external scheduler, or
 * `npm run cron` on your own machine. Each call publishes what is due and,
 * with the time left over, runs the periodic jobs (Drive import, inbox,
 * metrics, token refresh). See docs/deploy.md.
 *
 * Calls must carry `Authorization: Bearer <CRON_SECRET>` — Vercel Cron adds
 * that header by itself when the variable is set.
 */

// Vercel reads this as the function's time limit; the tick budgets itself a little under it.
export const maxDuration = 60;

async function tick(request: NextRequest): Promise<Response> {
  const secret = env.cronSecret;
  if (secret) {
    const given = request.headers.get("authorization") ?? "";
    if (!sameSecret(given, `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401 });
  } else if (!isLocalMode()) {
    // Without a secret anyone could trigger publishing; refuse rather than run open.
    return new Response("CRON_SECRET is not set", { status: 503 });
  }

  const report = await runTick(await getDb(), { budgetMs: 50_000 });
  return Response.json(report);
}

export const GET = tick;
export const POST = tick;
