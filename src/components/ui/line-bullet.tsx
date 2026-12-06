import type { ProviderId } from "@/lib/domain";
import { cn } from "@/lib/utils";

/**
 * A network, drawn the way a transit map draws a line: a coloured bullet with
 * a two-letter code. Deliberately not the networks' logos — those come with
 * brand rules of their own; add them where those rules allow.
 */

export const LINE_CODE: Record<ProviderId, string> = { tiktok: "TT", instagram: "IG", youtube: "YT", telegram: "TG" };
export const LINE_NAME: Record<ProviderId, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  telegram: "Telegram",
};

export const LINE_BG: Record<ProviderId, string> = {
  tiktok: "bg-tiktok",
  instagram: "bg-instagram",
  youtube: "bg-youtube",
  telegram: "bg-telegram",
};
export const LINE_BORDER: Record<ProviderId, string> = {
  tiktok: "border-tiktok",
  instagram: "border-instagram",
  youtube: "border-youtube",
  telegram: "border-telegram",
};
/** The colour of the code inside a filled bullet: whichever of paper and ink reads better on that line. */
export const LINE_ON: Record<ProviderId, string> = {
  tiktok: "text-ink",
  instagram: "text-paper",
  youtube: "text-paper",
  telegram: "text-paper",
};
/** For SVG and charts, where a class is not enough. */
export const LINE_VAR: Record<ProviderId, string> = {
  tiktok: "var(--color-tiktok)",
  instagram: "var(--color-instagram)",
  youtube: "var(--color-youtube)",
  telegram: "var(--color-telegram)",
};

const SIZES = {
  sm: "h-[18px] min-w-[22px] px-1 text-[12px]",
  md: "h-[22px] min-w-[27px] px-1.5 text-[14px]",
  lg: "h-8 min-w-[38px] px-2 text-[20px]",
};

export function LineBullet({
  provider,
  size = "md",
  muted = false,
  className,
}: {
  provider: ProviderId;
  size?: keyof typeof SIZES;
  /** Outline only: the account is selected nowhere, disconnected, or the stop is cancelled. */
  muted?: boolean;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={LINE_NAME[provider]}
      title={LINE_NAME[provider]}
      className={cn(
        "numerals inline-flex shrink-0 items-center justify-center rounded-sm leading-none font-bold tracking-wide",
        SIZES[size],
        // Hollow bullets take ink for the code: the line colours are for marks, not for small text.
        muted ? cn("border-2 bg-paper text-ink-2", LINE_BORDER[provider]) : cn(LINE_ON[provider], LINE_BG[provider]),
        className,
      )}
    >
      {LINE_CODE[provider]}
    </span>
  );
}
