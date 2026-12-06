import "server-only";

import { and, asc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { postTargets, queueSlots, type QueueSlot } from "@/lib/db/schema";
import { WEEKDAYS, type Weekday } from "@/lib/domain";
import { MINUTES_PER_DAY, nextFreeSlots, type SlotRule } from "@/lib/time";

export async function listSlots(db: DbOrTx, workspaceId: string): Promise<QueueSlot[]> {
  return db
    .select()
    .from(queueSlots)
    .where(eq(queueSlots.workspaceId, workspaceId))
    .orderBy(asc(queueSlots.weekday), asc(queueSlots.minuteOfDay));
}

/** Adds the time on each given weekday, skipping combinations that already exist. Returns how many were added. */
export async function addSlots(
  db: DbOrTx,
  workspaceId: string,
  input: { weekdays: Weekday[]; minuteOfDay: number; accountId?: string | null },
): Promise<number> {
  const { minuteOfDay } = input;
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= MINUTES_PER_DAY) return 0;
  const weekdays = [...new Set(input.weekdays)].filter((d) => WEEKDAYS.includes(d));
  if (weekdays.length === 0) return 0;
  const accountId = input.accountId ?? null;

  const existing = await db
    .select({ weekday: queueSlots.weekday })
    .from(queueSlots)
    .where(
      and(
        eq(queueSlots.workspaceId, workspaceId),
        eq(queueSlots.minuteOfDay, minuteOfDay),
        accountId ? eq(queueSlots.accountId, accountId) : isNull(queueSlots.accountId),
      ),
    );
  const have = new Set(existing.map((row) => row.weekday));
  const fresh = weekdays.filter((d) => !have.has(d));
  if (fresh.length === 0) return 0;

  await db.insert(queueSlots).values(fresh.map((weekday) => ({ workspaceId, accountId, weekday, minuteOfDay })));
  return fresh.length;
}

export async function removeSlot(db: DbOrTx, workspaceId: string, slotId: string): Promise<void> {
  await db.delete(queueSlots).where(and(eq(queueSlots.workspaceId, workspaceId), eq(queueSlots.id, slotId)));
}

/** Removes one time of day from every weekday at once (the queue page edits whole rows). */
export async function removeSlotTime(
  db: DbOrTx,
  workspaceId: string,
  input: { minuteOfDay: number; accountId?: string | null },
): Promise<void> {
  const accountId = input.accountId ?? null;
  await db
    .delete(queueSlots)
    .where(
      and(
        eq(queueSlots.workspaceId, workspaceId),
        eq(queueSlots.minuteOfDay, input.minuteOfDay),
        accountId ? eq(queueSlots.accountId, accountId) : isNull(queueSlots.accountId),
      ),
    );
}

/** The recurring times that apply to an account: its own slots plus the ones shared by all accounts. */
export async function slotRulesFor(db: DbOrTx, workspaceId: string, accountId: string): Promise<SlotRule[]> {
  const rows = await db
    .select({ weekday: queueSlots.weekday, minuteOfDay: queueSlots.minuteOfDay })
    .from(queueSlots)
    .where(
      and(eq(queueSlots.workspaceId, workspaceId), or(isNull(queueSlots.accountId), eq(queueSlots.accountId, accountId))),
    );
  return rows.map((row) => ({ weekday: row.weekday as Weekday, minuteOfDay: row.minuteOfDay }));
}

/** Instants (ms) from `after` on that already carry a post for this account. */
export async function takenInstants(db: DbOrTx, accountId: string, after: Date, exceptPostId?: string): Promise<number[]> {
  const rows = await db
    .select({ scheduledAt: postTargets.scheduledAt, postId: postTargets.postId })
    .from(postTargets)
    .where(
      and(
        eq(postTargets.accountId, accountId),
        inArray(postTargets.status, ["scheduled", "publishing", "processing"]),
        gte(postTargets.scheduledAt, after),
      ),
    );
  return rows.filter((row) => row.scheduledAt && row.postId !== exceptPostId).map((row) => row.scheduledAt!.getTime());
}

export async function nextSlotsForAccount(
  db: DbOrTx,
  input: {
    workspaceId: string;
    timezone: string;
    accountId: string;
    count: number;
    after?: Date;
    /** Extra instants to treat as taken, e.g. slots handed out earlier in the same batch. */
    reserved?: number[];
    exceptPostId?: string;
  },
): Promise<Date[]> {
  const after = input.after ?? new Date();
  const [rules, taken] = await Promise.all([
    slotRulesFor(db, input.workspaceId, input.accountId),
    takenInstants(db, input.accountId, after, input.exceptPostId),
  ]);
  return nextFreeSlots({
    rules,
    tz: input.timezone,
    after,
    count: input.count,
    taken: [...taken, ...(input.reserved ?? [])],
  });
}
