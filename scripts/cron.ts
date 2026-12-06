import "./env";

/**
 * Calls the worker endpoint once a minute — a stand-in for Vercel Cron or
 * pg_cron when you host the app yourself (or run a production build locally).
 *
 *   npm run cron
 *
 * Not needed in local mode: there the worker already runs inside the app server.
 */
const base = (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, "");
const url = `${base}/api/cron/tick`;
const secret = process.env.CRON_SECRET;

async function tick(): Promise<void> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
      signal: AbortSignal.timeout(58_000),
    });
    const body = await response.text();
    console.log(`${new Date().toISOString()}  ${response.status}  ${body.slice(0, 300)}`);
  } catch (error) {
    console.error(`${new Date().toISOString()}  failed after ${Date.now() - started} ms:`, error instanceof Error ? error.message : error);
  }
}

console.log(`Calling ${url} every minute. Press Ctrl+C to stop.`);
void tick();
setInterval(tick, 60_000);
