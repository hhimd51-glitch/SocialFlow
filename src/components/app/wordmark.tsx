import { cn } from "@/lib/utils";

/** The name set in the display face, with the product's one image: a stop on a line. */
export function Wordmark({ className, onDark = false }: { className?: string; onDark?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <svg viewBox="0 0 30 14" className="h-3.5 w-[30px] shrink-0" aria-hidden>
        <path d="M2 7h26" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        <circle
          cx="15"
          cy="7"
          r="5"
          fill="var(--color-signal)"
          stroke={onDark ? "var(--color-ink)" : "var(--color-paper)"}
          strokeWidth="2"
        />
      </svg>
      <span className="heading text-[1.65rem] tracking-[0.01em]">SocialFlow</span>
    </span>
  );
}
