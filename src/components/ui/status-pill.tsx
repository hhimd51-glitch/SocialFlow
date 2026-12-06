import { Ban, Check, Circle, CircleDashed, TriangleAlert, X } from "lucide-react";
import type { ReactNode } from "react";
import type { PostStatus, TargetStatus } from "@/lib/domain";
import { cn } from "@/lib/utils";

export type Tone = "draft" | "scheduled" | "moving" | "ok" | "partial" | "bad" | "off";

const TONE: Record<PostStatus | TargetStatus, Tone> = {
  draft: "draft",
  scheduled: "scheduled",
  publishing: "moving",
  processing: "moving",
  published: "ok",
  partial: "partial",
  failed: "bad",
  canceled: "off",
};

const STYLE: Record<Tone, string> = {
  draft: "border-line-strong border-dashed text-ink-3",
  scheduled: "border-line-strong text-ink",
  moving: "border-signal bg-signal text-ink",
  ok: "border-ok-wash bg-ok-wash text-ok",
  partial: "border-signal-wash bg-signal-wash text-signal-ink",
  bad: "border-bad-wash bg-bad-wash text-bad",
  off: "border-line bg-wash text-ink-3",
};

function Icon({ tone }: { tone: Tone }) {
  const cls = "size-3.5 shrink-0";
  switch (tone) {
    case "draft":
      return <CircleDashed className={cls} aria-hidden />;
    case "scheduled":
      return <Circle className={cls} aria-hidden />;
    case "moving":
      return <span className="size-2 shrink-0 animate-pulse-dot rounded-full bg-ink" aria-hidden />;
    case "ok":
      return <Check className={cls} strokeWidth={2.5} aria-hidden />;
    case "partial":
      return <TriangleAlert className={cls} aria-hidden />;
    case "bad":
      return <X className={cls} strokeWidth={2.5} aria-hidden />;
    case "off":
      return <Ban className={cls} aria-hidden />;
  }
}

/**
 * Status as a labelled pill. The label is passed in already translated. Give
 * it a post or target `status`, or a bare `tone` for anything else that should
 * speak the same visual language (an account's connection, for example).
 */
export function StatusPill({
  status,
  tone: explicitTone,
  children,
  className,
}: {
  status?: PostStatus | TargetStatus;
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  const tone = explicitTone ?? (status ? TONE[status] : "off");
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-sm leading-none font-semibold whitespace-nowrap",
        STYLE[tone],
        className,
      )}
    >
      <Icon tone={tone} />
      {children}
    </span>
  );
}

/** The same vocabulary as a bare mark, for dense places like the day rail. */
export function statusTone(status: PostStatus | TargetStatus): Tone {
  return TONE[status];
}
