import { describe, expect, it } from "vitest";
import {
  addLocalDays,
  fromDateTimeLocalValue,
  instantFromLocal,
  localDateKey,
  localParts,
  monthGrid,
  nextFreeSlots,
  parseMinuteOfDay,
  shiftMonth,
  toDateTimeLocalValue,
} from "@/lib/time";

const ALMATY = "Asia/Almaty"; // UTC+5, no daylight saving
const BERLIN = "Europe/Berlin"; // UTC+1 / UTC+2
const NEW_YORK = "America/New_York";

describe("local time conversion", () => {
  it("converts a wall-clock time to the right instant", () => {
    expect(instantFromLocal(ALMATY, 2026, 12, 6, 13 * 60 + 30).toISOString()).toBe("2026-12-06T08:30:00.000Z");
    expect(instantFromLocal(NEW_YORK, 2026, 7, 4, 9 * 60).toISOString()).toBe("2026-07-04T13:00:00.000Z");
  });

  it("reads local parts back, with ISO weekdays", () => {
    // 2026-12-06 is a Sunday.
    const p = localParts(new Date("2026-12-06T08:30:00Z"), ALMATY);
    expect(p).toEqual({ year: 2026, month: 12, day: 6, weekday: 7, minuteOfDay: 810 });
    // 20:00 UTC on Sunday is already Monday in Almaty.
    expect(localParts(new Date("2026-12-06T20:00:00Z"), ALMATY).weekday).toBe(1);
  });

  it("round-trips datetime-local values in the workspace zone", () => {
    const instant = new Date("2026-03-01T10:15:00Z");
    const value = toDateTimeLocalValue(instant, ALMATY);
    expect(value).toBe("2026-03-01T15:15");
    expect(fromDateTimeLocalValue(value, ALMATY)?.toISOString()).toBe(instant.toISOString());
    expect(fromDateTimeLocalValue("nonsense", ALMATY)).toBeNull();
  });

  it("keeps the local time of day across a daylight-saving change", () => {
    // Berlin leaves summer time on 2026-10-25; the day is 25 hours long.
    const before = instantFromLocal(BERLIN, 2026, 10, 24, 9 * 60);
    const after = addLocalDays(before, BERLIN, 2);
    expect(localParts(after, BERLIN).minuteOfDay).toBe(9 * 60);
    expect(localDateKey(after, BERLIN)).toBe("2026-10-26");
    expect(after.getTime() - before.getTime()).toBe(49 * 3_600_000);
  });

  it("parses HH:MM", () => {
    expect(parseMinuteOfDay("09:05")).toBe(545);
    expect(parseMinuteOfDay("9:05")).toBe(545);
    expect(parseMinuteOfDay("24:00")).toBeNull();
    expect(parseMinuteOfDay("12:60")).toBeNull();
  });
});

describe("nextFreeSlots", () => {
  // Three posts a day, every day.
  const daily = [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) =>
    [9 * 60, 13 * 60 + 30, 19 * 60].map((minuteOfDay) => ({ weekday: weekday as 1, minuteOfDay })),
  );

  it("returns upcoming slots in order, skipping the ones already past today", () => {
    // 11:00 in Almaty: the 09:00 slot is gone.
    const after = instantFromLocal(ALMATY, 2026, 12, 6, 11 * 60);
    const slots = nextFreeSlots({ rules: daily, tz: ALMATY, after, count: 4 });
    expect(slots.map((d) => toDateTimeLocalValue(d, ALMATY))).toEqual([
      "2026-12-06T13:30",
      "2026-12-06T19:00",
      "2026-12-07T09:00",
      "2026-12-07T13:30",
    ]);
  });

  it("does not hand out a slot that already carries a post", () => {
    const after = instantFromLocal(ALMATY, 2026, 12, 6, 11 * 60);
    const taken = [instantFromLocal(ALMATY, 2026, 12, 6, 13 * 60 + 30).getTime()];
    const slots = nextFreeSlots({ rules: daily, tz: ALMATY, after, count: 2, taken });
    expect(slots.map((d) => toDateTimeLocalValue(d, ALMATY))).toEqual(["2026-12-06T19:00", "2026-12-07T09:00"]);
  });

  it("excludes a slot that is exactly now", () => {
    const after = instantFromLocal(ALMATY, 2026, 12, 6, 13 * 60 + 30);
    const [first] = nextFreeSlots({ rules: daily, tz: ALMATY, after, count: 1 });
    expect(toDateTimeLocalValue(first, ALMATY)).toBe("2026-12-06T19:00");
  });

  it("respects weekdays", () => {
    // Only Wednesdays at 10:00. From Sunday 6 December the next are the 9th and 16th.
    const after = instantFromLocal(ALMATY, 2026, 12, 6, 0);
    const slots = nextFreeSlots({ rules: [{ weekday: 3, minuteOfDay: 600 }], tz: ALMATY, after, count: 2 });
    expect(slots.map((d) => localDateKey(d, ALMATY))).toEqual(["2026-12-09", "2026-12-16"]);
  });

  it("follows the wall clock through daylight saving", () => {
    // New York springs forward on 2026-03-08. 09:00 local is 14:00Z before and 13:00Z after.
    const after = instantFromLocal(NEW_YORK, 2026, 3, 7, 0);
    const rules = [6, 7, 1].map((weekday) => ({ weekday: weekday as 1, minuteOfDay: 9 * 60 }));
    const slots = nextFreeSlots({ rules, tz: NEW_YORK, after, count: 3 });
    expect(slots.map((d) => d.toISOString())).toEqual([
      "2026-03-07T14:00:00.000Z",
      "2026-03-08T13:00:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ]);
  });

  it("gives up instead of looping when there is nothing to find", () => {
    const after = new Date("2026-12-06T00:00:00Z");
    expect(nextFreeSlots({ rules: [], tz: ALMATY, after, count: 3 })).toEqual([]);
    expect(nextFreeSlots({ rules: daily, tz: ALMATY, after, count: 0 })).toEqual([]);
    const few = nextFreeSlots({ rules: [{ weekday: 1, minuteOfDay: 0 }], tz: ALMATY, after, count: 100, horizonDays: 14 });
    expect(few.length).toBe(2);
  });
});

describe("calendar", () => {
  it("builds a Monday-first six-week grid", () => {
    // December 2026 starts on a Tuesday.
    const grid = monthGrid(2026, 12, ALMATY);
    expect(grid).toHaveLength(42);
    expect(grid[0].key).toBe("2026-11-30");
    expect(grid[0].weekday).toBe(1);
    expect(grid[1]).toMatchObject({ key: "2026-12-01", inMonth: true });
    expect(grid[0].inMonth).toBe(false);
    expect(grid[41].key).toBe("2027-01-10");
    // Day boundaries are local midnights.
    expect(grid[1].start.toISOString()).toBe("2026-11-30T19:00:00.000Z");
  });

  it("shifts months across year boundaries", () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth(2026, 6, -18)).toEqual({ year: 2024, month: 12 });
  });
});
