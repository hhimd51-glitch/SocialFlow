import Link from "next/link";
import type { ProviderId, TargetStatus } from "@/lib/domain";
import { formatMinuteOfDay } from "@/lib/time";
import { LINE_BG, LINE_BORDER, LineBullet } from "@/components/ui/line-bullet";
import { cn } from "@/lib/utils";

/**
 * The day as a timetable: one line per account, a stop for every post, a tick
 * for every free queue slot. This is the picture the whole product hangs on,
 * so it is drawn with plain elements positioned by time — no chart library.
 */

export type RailStop = {
  id: string;
  minuteOfDay: number;
  status: TargetStatus;
  /** Accessible name and tooltip, e.g. "13:30 — Рецепт дня — Запланирован". */
  label: string;
  href?: string;
};

export type RailLine = {
  id: string;
  provider: ProviderId;
  name: string;
  stops: RailStop[];
  /** Free queue slots today, as minutes after midnight. */
  freeSlots: number[];
};

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];
const at = (minute: number) => ({ left: `${(minute / 1440) * 100}%` });

function Stop({ stop, provider }: { stop: RailStop; provider: ProviderId }) {
  const look: Record<TargetStatus, string> = {
    // Hollow: still to come. Solid: it has left. That is the whole legend.
    draft: cn("border-2 border-dashed bg-paper", LINE_BORDER[provider]),
    scheduled: cn("border-[3px] bg-paper", LINE_BORDER[provider]),
    publishing: "animate-pulse-dot border-2 border-ink bg-signal",
    processing: "animate-pulse-dot border-2 border-ink bg-signal",
    published: cn("border-2 border-paper", LINE_BG[provider]),
    // A failure is a different shape, not just a different colour: one of the lines is red too.
    failed: "rotate-45 rounded-[3px] border-2 border-paper bg-bad ring-2 ring-bad/30",
    canceled: "border-2 border-line-strong bg-wash",
  };
  const className = cn(
    "absolute top-1/2 block size-4 -translate-x-1/2 -translate-y-1/2 transition-transform",
    stop.status === "failed" ? "" : "rounded-full",
    look[stop.status],
  );

  return stop.href ? (
    <Link
      href={stop.href}
      title={stop.label}
      aria-label={stop.label}
      style={at(stop.minuteOfDay)}
      className={cn(className, "z-10 hover:scale-125 focus-visible:scale-125", stop.status === "failed" && "hover:rotate-45")}
    />
  ) : (
    <span role="img" title={stop.label} aria-label={stop.label} style={at(stop.minuteOfDay)} className={className} />
  );
}

export function DayRail({
  lines,
  nowMinute,
  freeSlotLabel,
  className,
}: {
  lines: RailLine[];
  /** Minutes after midnight for the "now" marker; null on days other than today. */
  nowMinute: number | null;
  freeSlotLabel: string;
  className?: string;
}) {
  return (
    <div className={className}>
      {/* On a phone the whole day has to fit the screen, so the names give way to the bullets alone. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 pt-5 sm:grid-cols-[minmax(7rem,11rem)_minmax(0,1fr)] sm:gap-x-4">
        {/* Line names. Rows here and in the track column share one height, so they line up. */}
        <div>
          {lines.map((line) => (
            <div key={line.id} className="flex h-11 min-w-0 items-center gap-2">
              <LineBullet provider={line.provider} size="sm" />
              <span className="truncate text-sm font-semibold max-sm:sr-only">{line.name}</span>
            </div>
          ))}
        </div>

        <div className="relative">
          {lines.map((line) => (
            <div key={line.id} className="relative h-11">
              <span
                aria-hidden
                className={cn("absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full opacity-25", LINE_BG[line.provider])}
              />
              {line.freeSlots.map((minute) => {
                const label = `${formatMinuteOfDay(minute)} — ${freeSlotLabel}`;
                return (
                  <span
                    key={minute}
                    role="img"
                    aria-label={label}
                    title={label}
                    style={at(minute)}
                    className={cn(
                      "absolute top-1/2 h-3 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-60",
                      LINE_BG[line.provider],
                    )}
                  />
                );
              })}
              {line.stops.map((stop) => (
                <Stop key={stop.id} stop={stop} provider={line.provider} />
              ))}
            </div>
          ))}

          {nowMinute !== null ? (
            <div aria-hidden className="pointer-events-none absolute inset-y-0 -top-5" style={at(nowMinute)}>
              <span className="numerals absolute top-0 -translate-x-1/2 rounded-xs bg-signal px-1 text-[13px] leading-4 font-bold text-ink">
                {formatMinuteOfDay(nowMinute)}
              </span>
              <span className="absolute top-4 bottom-6 w-0.5 -translate-x-1/2 bg-signal" />
            </div>
          ) : null}

          <div aria-hidden className="relative h-6 border-t border-line">
            {HOURS.map((hour) => (
              <span
                key={hour}
                className={cn(
                  "numerals absolute top-1.5 text-[13px] leading-none text-ink-3",
                  hour === 0 ? "" : hour === 24 ? "-translate-x-full" : "-translate-x-1/2",
                  // Every six hours is enough on a narrow screen.
                  hour % 6 !== 0 && "max-sm:hidden",
                )}
                style={{ left: `${(hour / 24) * 100}%` }}
              >
                {String(hour).padStart(2, "0")}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
