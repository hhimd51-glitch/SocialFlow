import { Skeleton } from "@/components/ui/panel";

/** What a workspace page shows while its data streams in. Part of the prerendered shell. */
export function PageSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div aria-busy="true">
      <Skeleton className="mb-6 h-11 w-56" />
      <div className="space-y-4">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className={i === 0 ? "h-40 bg-paper" : "h-64 bg-paper"} />
        ))}
      </div>
    </div>
  );
}
