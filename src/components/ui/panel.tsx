import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Panel({ className, ...props }: ComponentProps<"section">) {
  return <section className={cn("rounded-lg border border-line bg-paper", className)} {...props} />;
}

export function PanelHeader({
  title,
  aside,
  className,
}: {
  title: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-12 items-center justify-between gap-3 border-b border-line px-4 py-2", className)}>
      <h2 className="text-base font-bold">{title}</h2>
      {aside}
    </div>
  );
}

export function PageHeader({ title, lead, actions }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="heading text-[2.5rem]">{title}</h1>
        {lead ? <p className="mt-1.5 max-w-[68ch] text-ink-2">{lead}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function EmptyState({
  title,
  hint,
  action,
  className,
}: {
  title: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-start gap-3 px-4 py-8", className)}>
      <div>
        <p className="font-semibold">{title}</p>
        {hint ? <p className="mt-0.5 text-ink-3">{hint}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-md bg-wash-2", className)} />;
}

/** A notice inside the page flow: what is going on and, where possible, what to do about it. */
export function Notice({
  tone = "info",
  className,
  children,
}: {
  tone?: "info" | "warn" | "bad" | "ok";
  className?: string;
  children: ReactNode;
}) {
  const styles = {
    info: "border-line bg-wash text-ink-2",
    warn: "border-signal bg-signal-wash text-signal-ink",
    bad: "border-bad/30 bg-bad-wash text-bad",
    ok: "border-ok/30 bg-ok-wash text-ok",
  };
  return (
    <div role={tone === "bad" ? "alert" : undefined} className={cn("rounded-md border px-3 py-2 text-sm", styles[tone], className)}>
      {children}
    </div>
  );
}
