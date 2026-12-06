import { TZDate } from "@date-fns/tz";
import type { Weekday } from "@/lib/domain";

/**
 * Time-zone arithmetic for the queue and the calendar.
 *
 * Instants are always plain `Date`s (UTC underneath). Anything a person reads
 * or types — "Tuesday 13:30", "6 December" — is local to the workspace time
 * zone and is converted here, so daylight-saving shifts are handled in one place.
 */

export const MINUTES_PER_DAY = 1440;

export type LocalParts = {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  /** ISO weekday, 1 = Monday … 7 = Sunday */
  weekday: Weekday;
  minuteOfDay: number;
};

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function localParts(instant: Date, tz: string): LocalParts {
  const d = new TZDate(instant.getTime(), tz);
  const jsDay = d.getDay(); // 0 = Sunday
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    weekday: (jsDay === 0 ? 7 : jsDay) as Weekday,
    minuteOfDay: d.getHours() * 60 + d.getMinutes(),
  };
}

/** The instant at which the wall clock in `tz` shows the given local date and time. */
export function instantFromLocal(tz: string, year: number, month: number, day: number, minuteOfDay = 0): Date {
  const d = new TZDate(year, month - 1, day, Math.floor(minuteOfDay / 60), minuteOfDay % 60, 0, tz);
  return new Date(d.getTime());
}

export function startOfLocalDay(instant: Date, tz: string): Date {
  const p = localParts(instant, tz);
  return instantFromLocal(tz, p.year, p.month, p.day, 0);
}

/** Move by whole calendar days in `tz`, keeping the local time of day (a DST day is 23 or 25 hours). */
export function addLocalDays(instant: Date, tz: string, days: number): Date {
  const p = localParts(instant, tz);
  // Day overflow is normalised by the Date constructor (e.g. 32 January → 1 February).
  return instantFromLocal(tz, p.year, p.month, p.day + days, p.minuteOfDay);
}

/** `YYYY-MM-DD` of the local date in `tz`. */
export function localDateKey(instant: Date, tz: string): string {
  const p = localParts(instant, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function parseDateKey(key: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

export function formatMinuteOfDay(minuteOfDay: number): string {
  const h = Math.floor(minuteOfDay / 60);
  const m = minuteOfDay % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Parses "HH:MM" (24-hour). */
export function parseMinuteOfDay(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Value for `<input type="datetime-local">` showing `instant` in `tz`
 * (the browser's own zone is irrelevant: the workspace zone is what counts).
 */
export function toDateTimeLocalValue(instant: Date, tz: string): string {
  const p = localParts(instant, tz);
  return `${localDateKey(instant, tz)}T${formatMinuteOfDay(p.minuteOfDay)}`;
}

export function fromDateTimeLocalValue(value: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const minuteOfDay = Number(m[4]) * 60 + Number(m[5]);
  if (minuteOfDay >= MINUTES_PER_DAY) return null;
  const instant = instantFromLocal(tz, Number(m[1]), Number(m[2]), Number(m[3]), minuteOfDay);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

/* ─────────────────────────────── queue slots ─────────────────────────────── */

export type SlotRule = { weekday: Weekday; minuteOfDay: number };

/**
 * The next `count` free slot instants strictly after `after`.
 *
 * `taken` holds instants (ms since epoch) that already carry a post for the
 * account in question; a slot counts as taken when a post sits within one
 * minute of it. Looks at most `horizonDays` ahead, so an empty rule set or a
 * fully booked calendar ends the search instead of looping forever.
 */
export function nextFreeSlots(opts: {
  rules: SlotRule[];
  tz: string;
  after: Date;
  count: number;
  taken?: Iterable<number>;
  horizonDays?: number;
}): Date[] {
  const { rules, tz, after, count } = opts;
  const horizonDays = opts.horizonDays ?? 366;
  if (rules.length === 0 || count <= 0) return [];

  const takenMinutes = new Set<number>();
  for (const ms of opts.taken ?? []) takenMinutes.add(Math.round(ms / 60_000));

  const byWeekday = new Map<number, number[]>();
  for (const rule of rules) {
    const list = byWeekday.get(rule.weekday) ?? [];
    if (!list.includes(rule.minuteOfDay)) list.push(rule.minuteOfDay);
    byWeekday.set(rule.weekday, list);
  }
  for (const list of byWeekday.values()) list.sort((a, b) => a - b);

  const result: Date[] = [];
  const start = localParts(after, tz);

  for (let offset = 0; offset <= horizonDays && result.length < count; offset++) {
    const dayStart = instantFromLocal(tz, start.year, start.month, start.day + offset, 0);
    const day = localParts(dayStart, tz);
    for (const minuteOfDay of byWeekday.get(day.weekday) ?? []) {
      const instant = instantFromLocal(tz, day.year, day.month, day.day, minuteOfDay);
      if (instant.getTime() <= after.getTime()) continue;
      // On a spring-forward day a slot inside the skipped hour lands on the next valid minute;
      // two rules can then collapse onto the same instant.
      const minute = Math.round(instant.getTime() / 60_000);
      if (takenMinutes.has(minute)) continue;
      takenMinutes.add(minute);
      result.push(instant);
      if (result.length === count) break;
    }
  }
  return result;
}

/* ──────────────────────────────── calendar ──────────────────────────────── */

export type CalendarDay = {
  /** `YYYY-MM-DD` */
  key: string;
  day: number;
  month: number;
  year: number;
  weekday: Weekday;
  inMonth: boolean;
  /** First instant of the day in the workspace zone. */
  start: Date;
};

/** Six Monday-first weeks covering the given month. */
export function monthGrid(year: number, month: number, tz: string): CalendarDay[] {
  const first = instantFromLocal(tz, year, month, 1, 0);
  const lead = localParts(first, tz).weekday - 1;
  const days: CalendarDay[] = [];
  for (let i = 0; i < 42; i++) {
    const start = instantFromLocal(tz, year, month, 1 - lead + i, 0);
    const p = localParts(start, tz);
    days.push({
      key: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`,
      day: p.day,
      month: p.month,
      year: p.year,
      weekday: p.weekday,
      inMonth: p.month === month && p.year === year,
      start,
    });
  }
  return days;
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12 + 12) % 12 + 1 };
}
