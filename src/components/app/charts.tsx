"use client";

import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";

/**
 * The two charts the analytics page needs, drawn with plain elements instead
 * of a chart library: both are simple enough that owning the marks (2px lines,
 * thin bars with a rounded data end, hairline grid) is less code than
 * configuring a library to draw them the same way — and they render on the
 * server, so the page shows its numbers before any script runs.
 *
 * Both follow the same contract: hovering or focusing shows the exact value
 * for one day, the arrow keys step through days, and every value is also in
 * the table view next to the chart (see <ChartOrTable>).
 */

type Readout = { label: string; value: string };

function Tooltip({ readout, left }: { readout: Readout; left: number }) {
  return (
    <div
      role="status"
      className="pointer-events-none absolute -top-1 z-10 rounded-sm bg-ink px-2 py-1 text-paper shadow-pop"
      style={{
        // Keep the box inside the plot at both ends.
        left: `${left}%`,
        transform: `translate(${left < 12 ? "0" : left > 88 ? "-100%" : "-50%"}, -100%)`,
      }}
    >
      {/* The value leads: the reader already knows which day they pointed at. */}
      <p className="text-sm leading-tight font-bold whitespace-nowrap">{readout.value}</p>
      <p className="text-xs leading-tight whitespace-nowrap text-paper/75">{readout.label}</p>
    </div>
  );
}

/** Picks the index under the pointer and steps through indexes with the arrow keys. */
function useActiveIndex(count: number) {
  const [active, setActive] = useState<number | null>(null);
  return {
    active,
    handlers: {
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        const ratio = (event.clientX - box.left) / box.width;
        setActive(Math.max(0, Math.min(count - 1, Math.floor(ratio * count))));
      },
      onPointerLeave: () => setActive(null),
      onFocus: () => setActive((current) => current ?? count - 1),
      onBlur: () => setActive(null),
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowLeft" ? -1 : 1;
        setActive((current) => Math.max(0, Math.min(count - 1, (current ?? count - 1) + step)));
      },
    },
  };
}

/* ───────────────────────────────── sparkline ───────────────────────────────── */

export type SparkPoint = { label: string; value: number | null; text: string };

/**
 * A trend line for one series: 2px line, a 10% wash under it, a dot on the
 * latest reading. No axis — the tile around it states the current value and
 * the change; this shows the shape of how it got there.
 */
export function Sparkline({
  points,
  color,
  label,
  hint,
  className,
}: {
  points: SparkPoint[];
  /** A CSS colour, e.g. `var(--color-tiktok)`. */
  color: string;
  /** Accessible name: what the line shows. */
  label: string;
  /** Read after the name: how to step through the days. */
  hint: string;
  className?: string;
}) {
  const { active, handlers } = useActiveIndex(points.length);
  const known = points.flatMap((point, index) => (point.value === null ? [] : [{ index, value: point.value }]));
  if (known.length === 0) return <div className={cn("h-14", className)} />;

  const min = Math.min(...known.map((p) => p.value));
  const max = Math.max(...known.map((p) => p.value));
  const span = max - min || 1;
  const x = (index: number) => (points.length > 1 ? (index / (points.length - 1)) * 100 : 50);
  // Leave a little air above and below so the line never touches the edge.
  const y = (value: number) => 12 + (1 - (value - min) / span) * 76;

  const line = known.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.index).toFixed(2)},${y(p.value).toFixed(2)}`).join(" ");
  const first = known[0];
  const last = known[known.length - 1];
  const area = `${line} L${x(last.index).toFixed(2)},100 L${x(first.index).toFixed(2)},100 Z`;

  // The reading shown on hover: the pointed-at day, or the nearest day that has one.
  const shown =
    active === null
      ? null
      : known.reduce((best, p) => (Math.abs(p.index - active) < Math.abs(best.index - active) ? p : best), known[0]);

  return (
    <div
      {...handlers}
      tabIndex={0}
      role="img"
      aria-label={`${label}. ${hint}`}
      className={cn("relative h-14 touch-pan-y rounded-xs", className)}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
        <path d={area} fill={color} opacity={0.1} />
        <path
          d={line}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {shown ? (
        <span aria-hidden className="absolute inset-y-0 w-px bg-line-strong" style={{ left: `${x(shown.index)}%` }} />
      ) : null}
      {/* The dot sits on the latest reading, or on the one being read. A ring in the surface colour keeps it clear of the line. */}
      <span
        aria-hidden
        className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-paper"
        style={{
          left: `${x((shown ?? last).index)}%`,
          top: `${y((shown ?? last).value)}%`,
          background: color,
        }}
      />
      {shown ? (
        <Tooltip readout={{ label: points[shown.index].label, value: points[shown.index].text }} left={x(shown.index)} />
      ) : null}
    </div>
  );
}

/* ───────────────────────────────── columns ───────────────────────────────── */

export type ColumnDatum = { label: string; value: number; text: string; tick?: string };

/** Round axis steps: 1, 2, 5, 10, 20, 50 … so the ticks are numbers people say. */
function axisTop(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 1, ticks: [0, 1] };
  const rough = max / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power);
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

/**
 * One series of counts per day as thin columns: at most 14px wide, rounded at
 * the data end, square on the baseline, all in one colour — the days are not
 * categories, so colour has nothing to say here.
 */
export function ColumnChart({ data, label, hint }: { data: ColumnDatum[]; label: string; hint: string }) {
  const { active, handlers } = useActiveIndex(data.length);
  const { top, ticks } = axisTop(Math.max(0, ...data.map((d) => d.value)));
  const center = (index: number) => ((index + 0.5) / data.length) * 100;

  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
      {/* Value axis: clean numbers, each centred on its gridline. */}
      <div className="relative h-40 w-6 text-right" aria-hidden>
        {ticks.map((tick) => (
          <span
            key={tick}
            className="numerals absolute right-0 translate-y-1/2 text-[13px] leading-none text-ink-3"
            style={{ bottom: `${(tick / top) * 100}%` }}
          >
            {tick}
          </span>
        ))}
      </div>

      <div
        {...handlers}
        tabIndex={0}
        role="img"
        aria-label={`${label}. ${hint}`}
        className="relative h-40 touch-pan-y rounded-xs"
      >
        {ticks.map((tick) => (
          <span
            key={tick}
            aria-hidden
            className={cn("absolute inset-x-0 h-px", tick === 0 ? "bg-line-strong" : "bg-line")}
            style={{ bottom: `${(tick / top) * 100}%` }}
          />
        ))}
        <div className="absolute inset-0 flex items-end" aria-hidden>
          {data.map((datum, index) => (
            <div key={index} className="flex h-full min-w-0 flex-1 items-end justify-center px-px">
              <div
                className={cn(
                  "w-full max-w-3.5 transition-colors",
                  datum.value > 0 && "min-h-[3px] rounded-t-[4px]",
                  index === active ? "bg-ink-3" : "bg-ink",
                )}
                style={{ height: `${(datum.value / top) * 100}%` }}
              />
            </div>
          ))}
        </div>
        {active !== null ? (
          <Tooltip readout={{ label: data[active].label, value: data[active].text }} left={center(active)} />
        ) : null}
      </div>

      {/* Time axis: a handful of dates, not one per column. */}
      <div />
      <div className="relative h-5" aria-hidden>
        {data.map((datum, index) =>
          datum.tick ? (
            <span
              key={index}
              className={cn(
                "numerals absolute top-1.5 text-[13px] leading-none whitespace-nowrap text-ink-3",
                index === 0 ? "" : index === data.length - 1 ? "-translate-x-full" : "-translate-x-1/2",
              )}
              style={{ left: `${index === 0 ? 0 : index === data.length - 1 ? 100 : center(index)}%` }}
            >
              {datum.tick}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}

/* ────────────────────────────── chart or table ────────────────────────────── */

/**
 * Every chart has a table twin with the same numbers: for screen readers, for
 * copying values out, and for anyone who simply reads tables faster.
 */
export function ChartOrTable({
  title,
  aside,
  labels,
  chart,
  table,
}: {
  title: ReactNode;
  aside?: ReactNode;
  labels: { group: string; chart: string; table: string };
  chart: ReactNode;
  table: ReactNode;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <section className="rounded-lg border border-line bg-paper">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-2">
        <h2 className="text-base font-bold">{title}</h2>
        <div className="flex items-center gap-3">
          {aside}
          <Segmented
            label={labels.group}
            value={view}
            onChange={setView}
            options={[
              { value: "chart", label: labels.chart },
              { value: "table", label: labels.table },
            ]}
          />
        </div>
      </div>
      {view === "chart" ? chart : <div className="max-h-96 overflow-auto">{table}</div>}
    </section>
  );
}
