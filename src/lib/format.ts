import type { Locale } from "@/lib/domain";
import { localDateKey } from "@/lib/time";

/**
 * Display formatting. Everything takes the workspace time zone explicitly:
 * a schedule must read the same for every member, wherever their browser is.
 */

const cache = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: Locale, tz: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${tz}|${JSON.stringify(options)}`;
  let fmt = cache.get(key);
  if (!fmt) cache.set(key, (fmt = new Intl.DateTimeFormat(locale, { timeZone: tz, ...options })));
  return fmt;
}

/** 13:30 — always 24-hour, the way a timetable prints it. */
export function formatTime(date: Date, tz: string, locale: Locale): string {
  return formatter(locale, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

/** 6 декабря / 6 December */
export function formatDay(date: Date, tz: string, locale: Locale): string {
  return formatter(locale, tz, { day: "numeric", month: "long" }).format(date);
}

/** 6 дек. / 6 Dec */
export function formatDayShort(date: Date, tz: string, locale: Locale): string {
  return formatter(locale, tz, { day: "numeric", month: "short" }).format(date);
}

/** воскресенье, 6 декабря */
export function formatDayLong(date: Date, tz: string, locale: Locale): string {
  return formatter(locale, tz, { weekday: "long", day: "numeric", month: "long" }).format(date);
}

/** декабрь 2026 г. / December 2026 */
export function formatMonth(date: Date, tz: string, locale: Locale): string {
  const text = formatter(locale, tz, { month: "long", year: "numeric" }).format(date);
  return text.replace(/\s*г\.$/, "");
}

export type DayWords = { today: string; tomorrow: string; yesterday: string };

/** "Сегодня", "Завтра", "Вчера", otherwise the short date. */
export function formatRelativeDay(date: Date, tz: string, locale: Locale, words: DayWords, now = new Date()): string {
  const key = localDateKey(date, tz);
  if (key === localDateKey(now, tz)) return words.today;
  if (key === localDateKey(new Date(now.getTime() + 86_400_000), tz)) return words.tomorrow;
  if (key === localDateKey(new Date(now.getTime() - 86_400_000), tz)) return words.yesterday;
  return formatDayShort(date, tz, locale);
}

/** "Сегодня, 13:30" */
export function formatDayTime(date: Date, tz: string, locale: Locale, words: DayWords, now = new Date()): string {
  return `${formatRelativeDay(date, tz, locale, words, now)}, ${formatTime(date, tz, locale)}`;
}

/** 12 400 → "12,4 тыс." / "12.4K" */
export function formatCount(value: number | null | undefined, locale: Locale): string {
  if (value === null || value === undefined) return "—";
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function formatNumber(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale).format(value);
}

/** +120 / −8 / 0 */
export function formatDelta(value: number, locale: Locale): string {
  if (value === 0) return "0";
  const abs = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(Math.abs(value));
  return `${value > 0 ? "+" : "−"}${abs}`;
}

/** 0:24, 12:05, 1:02:03 */
export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms < 0) return "";
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function formatBytes(bytes: number, locale: Locale): string {
  const units = locale === "ru" ? ["Б", "КБ", "МБ", "ГБ"] : ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${units[unit]}`;
}

/** First line of a caption, for lists. */
export function captionPreview(caption: string, max = 90): string {
  const line = caption.split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
