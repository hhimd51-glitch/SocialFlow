import "server-only";

import type { ComposerAccount } from "@/components/app/composer";
import type { Creator } from "@/components/app/composer-networks";
import type { Db } from "@/lib/db";
import type { Workspace } from "@/lib/db/schema";
import type { Locale } from "@/lib/domain";
import { formatDayTime } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { instantFromLocal, parseDateKey, toDateTimeLocalValue } from "@/lib/time";
import { getTikTokCreatorInfo, listUsableAccounts } from "./accounts";
import { listSlots, nextSlotsForAccount } from "./queue";

/** What the post editor needs to know about the workspace: its accounts, and where each one's queue stands. */
export async function composerContext(
  db: Db,
  workspace: Workspace,
  opts: { locale: Locale; t: Translate; now: Date; exceptPostId?: string },
): Promise<{ accounts: ComposerAccount[]; hasSlots: boolean }> {
  const { locale, t, now } = opts;
  const words = { today: t("common.today"), tomorrow: t("common.tomorrow"), yesterday: t("common.yesterday") };
  const [rows, slots] = await Promise.all([listUsableAccounts(db, workspace.id), listSlots(db, workspace.id)]);

  const accounts = await Promise.all(
    rows.map(async (account): Promise<ComposerAccount> => {
      const [next] = await nextSlotsForAccount(db, {
        workspaceId: workspace.id,
        timezone: workspace.timezone,
        accountId: account.id,
        count: 1,
        after: now,
        exceptPostId: opts.exceptPostId,
      });
      return {
        id: account.id,
        provider: account.provider,
        name: account.displayName,
        status: account.status,
        nextSlot: next ? formatDayTime(next, workspace.timezone, locale, words, now) : null,
      };
    }),
  );
  return { accounts, hasSlots: slots.length > 0 };
}

const FIVE_MINUTES = 5 * 60_000;

/**
 * Starting values for the "exact time" field: an hour from now, rounded up to
 * five minutes — or noon of the day the editor was opened for from the calendar.
 */
export function composerTimes(now: Date, tz: string, dateKey?: string): { at: string; minAt: string } {
  let at = new Date(Math.ceil((now.getTime() + 3_600_000) / FIVE_MINUTES) * FIVE_MINUTES);
  const day = dateKey ? parseDateKey(dateKey) : null;
  if (day) {
    const noon = instantFromLocal(tz, day.year, day.month, day.day, 12 * 60);
    if (noon.getTime() > now.getTime()) at = noon;
  }
  return { at: toDateTimeLocalValue(at, tz), minAt: toDateTimeLocalValue(now, tz) };
}

/**
 * TikTok's current posting settings for those of the given accounts that are
 * TikTok accounts. The editor needs them before it can show TikTok's options;
 * fetching them here means it opens with them in place. A failed lookup is
 * passed on as such, and the editor offers to try again.
 */
export async function tiktokCreators(db: Db, workspaceId: string, accountIds: string[]): Promise<Record<string, Creator>> {
  const wanted = new Set(accountIds);
  const accounts = (await listUsableAccounts(db, workspaceId)).filter(
    (account) => account.provider === "tiktok" && wanted.has(account.id),
  );
  const entries = await Promise.all(
    accounts.map(async (account): Promise<[string, Creator]> => {
      try {
        const info = await getTikTokCreatorInfo(db, account);
        return [account.id, info ? { status: "ready", info } : { status: "error" }];
      } catch {
        return [account.id, { status: "error" }];
      }
    }),
  );
  return Object.fromEntries(entries);
}
