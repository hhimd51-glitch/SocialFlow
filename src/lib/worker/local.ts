import "server-only";

import { getDb } from "@/lib/db";
import { isLocalMode } from "@/lib/env";
import { runTick } from "./tick";

/**
 * In local mode the worker runs inside the app server, once a minute, so
 * `npm run dev` is all it takes: scheduled posts go out, the Drive folder is
 * checked, numbers are refreshed. Deployed, the same work is triggered from
 * outside through /api/cron/tick instead (see docs/deploy.md).
 */

const INTERVAL_MS = 60_000;

const state = globalThis as unknown as { __socialflowWorker?: { timer: NodeJS.Timeout; busy: boolean } };

export function startLocalWorker(): void {
  // One timer per process, also across hot reloads in `next dev`.
  if (!isLocalMode() || state.__socialflowWorker) return;

  const worker = { busy: false, timer: undefined as unknown as NodeJS.Timeout };
  worker.timer = setInterval(async () => {
    if (worker.busy) return;
    worker.busy = true;
    try {
      await runTick(await getDb(), { budgetMs: 40_000 });
    } catch (error) {
      console.error("[worker] tick failed:", error);
    } finally {
      worker.busy = false;
    }
  }, INTERVAL_MS);
  // Never keep the process alive just for the timer.
  worker.timer.unref();
  state.__socialflowWorker = worker;
}
