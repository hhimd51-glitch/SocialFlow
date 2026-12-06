import "server-only";

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { rowsOf, type Db } from "@/lib/db";
import { jobState } from "@/lib/db/schema";
import type { FetchLike } from "@/lib/providers/types";
import { syncAllSources } from "@/lib/services/sources";
import { claimDueTargets, failInterrupted, msUntilNextDue, publishTarget, type PublishOutcome } from "./publish";
import { keepTokensAlive, syncAllInboxes, syncAllMetrics } from "./sync";

/**
 * One pass of the worker. Something calls this about once a minute — Vercel
 * Cron, Supabase's pg_cron, or `npm run cron` — through /api/cron/tick.
 *
 * Publishing comes first and gets most of the time budget. Whatever is left
 * goes to the periodic jobs, each of which runs at most once per its interval
 * no matter how often the tick fires.
 */

export type TickReport = {
  published: number;
  processing: number;
  retried: number;
  failed: number;
  interrupted: number;
  jobs: string[];
  durationMs: number;
};

export type TickOptions = {
  /** Total time this pass may take. Keep it under the platform's function timeout. */
  budgetMs?: number;
  fetch?: FetchLike;
  now?: () => Date;
  /** Skip the periodic jobs (tests of the publishing path). */
  publishOnly?: boolean;
};

const BATCH = 5;
/** Wait this long for a target that is about to come due (a chunked upload continuing, a quick poll). */
const LINGER_MS = 3_000;

const MINUTE = 60_000;
const JOBS: { key: string; everyMs: number; run: (db: Db, opts: { deadline: number; fetch?: FetchLike }) => Promise<unknown> }[] = [
  { key: "drive_sync", everyMs: 5 * MINUTE, run: syncAllSources },
  { key: "inbox_sync", everyMs: 5 * MINUTE, run: syncAllInboxes },
  { key: "metrics_sync", everyMs: 60 * MINUTE, run: syncAllMetrics },
  { key: "token_keepalive", everyMs: 12 * 60 * MINUTE, run: keepTokensAlive },
];

/**
 * Takes the job if nobody ran it within `everyMs`. The check and the claim are
 * one statement, so two overlapping ticks cannot both win.
 */
export async function tryStartJob(db: Db, key: string, everyMs: number, now: Date): Promise<boolean> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const cutoff = sql`${new Date(now.getTime() - everyMs).toISOString()}::timestamptz`;
  const result = await db.execute(sql`
    insert into ${jobState} (key, value, updated_at)
    values (${key}, '{}'::jsonb, ${at})
    on conflict (key) do update set updated_at = excluded.updated_at
      where ${jobState.updatedAt} <= ${cutoff}
    returning key
  `);
  return rowsOf(result).length > 0;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runTick(db: Db, options: TickOptions = {}): Promise<TickReport> {
  const started = Date.now();
  const budgetMs = options.budgetMs ?? 50_000;
  const deadline = started + budgetMs;
  // Leave the tail of the budget for bookkeeping and the periodic jobs.
  const publishDeadline = started + budgetMs * 0.8;
  const now = options.now ?? (() => new Date());
  const workerId = randomUUID();

  const report: TickReport = {
    published: 0,
    processing: 0,
    retried: 0,
    failed: 0,
    interrupted: 0,
    jobs: [],
    durationMs: 0,
  };
  const count = (outcome: PublishOutcome) => {
    if (outcome === "published") report.published++;
    else if (outcome === "processing") report.processing++;
    else if (outcome === "retry") report.retried++;
    else if (outcome === "failed") report.failed++;
  };

  report.interrupted = await failInterrupted(db, now());

  while (Date.now() < publishDeadline) {
    const claimed = await claimDueTargets(db, { workerId, limit: BATCH, now: now() });
    if (claimed.length === 0) {
      const wait = await msUntilNextDue(db, now(), LINGER_MS);
      if (wait === null || Date.now() + wait >= publishDeadline) break;
      await sleep(Math.max(wait, 50));
      continue;
    }
    // Different accounts, different networks: let a batch run side by side.
    const outcomes = await Promise.all(
      claimed.map((id) =>
        publishTarget(db, id, { deadline: publishDeadline, now, fetch: options.fetch }).catch((error) => {
          console.error(`[tick] target ${id}:`, error);
          return "failed" as const;
        }),
      ),
    );
    outcomes.forEach(count);
  }

  if (!options.publishOnly) {
    for (const job of JOBS) {
      if (Date.now() >= deadline - 2_000) break;
      if (!(await tryStartJob(db, job.key, job.everyMs, now()))) continue;
      try {
        await job.run(db, { deadline, fetch: options.fetch });
        report.jobs.push(job.key);
      } catch (error) {
        console.error(`[tick] job ${job.key}:`, error);
      }
    }
  }

  report.durationMs = Date.now() - started;
  return report;
}
