"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import type { Weekday } from "@/lib/domain";
import { getAccount } from "@/lib/services/accounts";
import { addSlots, removeSlot, removeSlotTime } from "@/lib/services/queue";
import { parseMinuteOfDay } from "@/lib/time";
import { isUuid } from "@/lib/utils";
import { fail, inWorkspace, type Result } from "./shared";

const weekday = z.number().int().min(1).max(7);
const minuteOfDay = z.number().int().min(0).max(1439);
const scope = z.guid().nullable();

const addInput = z.object({ time: z.string().max(10), weekdays: z.array(weekday).max(7), accountId: scope });

/** Adds a posting time on the chosen weekdays, for one account or for all of them. */
export async function addSlotsAction(slug: string, input: unknown): Promise<Result<{ added: number }>> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    const parsed = addInput.safeParse(input);
    if (!parsed.success) return fail("time_invalid");
    const minute = parseMinuteOfDay(parsed.data.time);
    if (minute === null) return fail("time_invalid");
    if (parsed.data.weekdays.length === 0) return fail("days_required");
    if (parsed.data.accountId && !(await getAccount(db, access.workspace.id, parsed.data.accountId))) {
      return fail("notFound");
    }
    const added = await addSlots(db, access.workspace.id, {
      weekdays: parsed.data.weekdays as Weekday[],
      minuteOfDay: minute,
      accountId: parsed.data.accountId,
    });
    refresh();
    return { ok: true, added };
  });
}

const cellInput = z.object({ minuteOfDay, weekday, accountId: scope, slotId: z.guid().nullable() });

/** One cell of the timetable: removes the slot when it exists, adds it when it does not. */
export async function toggleSlotAction(slug: string, input: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    const parsed = cellInput.safeParse(input);
    if (!parsed.success) return fail("time_invalid");
    const cell = parsed.data;
    if (cell.slotId) {
      await removeSlot(db, access.workspace.id, cell.slotId);
    } else {
      if (cell.accountId && !(await getAccount(db, access.workspace.id, cell.accountId))) return fail("notFound");
      await addSlots(db, access.workspace.id, {
        weekdays: [cell.weekday as Weekday],
        minuteOfDay: cell.minuteOfDay,
        accountId: cell.accountId,
      });
    }
    refresh();
    return { ok: true };
  });
}

/** Removes a whole row of the timetable: one time, on every weekday. */
export async function removeSlotTimeAction(slug: string, minute: unknown, accountId: unknown): Promise<Result> {
  return inWorkspace(slug, "editor", async ({ access, db }) => {
    const parsedMinute = minuteOfDay.safeParse(minute);
    if (!parsedMinute.success) return fail("time_invalid");
    await removeSlotTime(db, access.workspace.id, {
      minuteOfDay: parsedMinute.data,
      accountId: isUuid(accountId) ? accountId : null,
    });
    refresh();
    return { ok: true };
  });
}
