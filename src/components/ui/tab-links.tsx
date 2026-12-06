import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Filters that live in the URL: the same look as <Segmented>, but each choice
 * is a link, so the filtered view can be bookmarked and the back button works.
 */
export function TabLinks({
  tabs,
  current,
  label,
  className,
}: {
  tabs: { id: string; href: string; label: ReactNode; count?: number }[];
  current: string;
  /** Accessible name of the group. */
  label: string;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("max-w-full overflow-x-auto", className)}>
      <ul className="inline-flex rounded-md border border-line-strong bg-paper p-0.5">
        {tabs.map((tab) => {
          const active = tab.id === current;
          return (
            <li key={tab.id}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-[5px] px-3 text-sm font-semibold whitespace-nowrap transition-colors",
                  active ? "bg-ink text-paper" : "text-ink-2 hover:bg-wash",
                )}
              >
                {tab.label}
                {tab.count ? (
                  <span className={cn("numerals text-[15px] leading-none", active ? "text-paper/75" : "text-ink-3")}>
                    {tab.count}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
