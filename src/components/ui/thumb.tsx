import { Film, ImageIcon, Type } from "lucide-react";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

type Media = { kind: "video" | "image"; thumbUrl: string | null; durationMs: number | null } | null | undefined;

const SIZES = {
  xs: "w-7",
  row: "w-8",
  sm: "w-10",
  md: "w-16",
  lg: "w-28",
  /** As wide as its container: tiles in the media library. */
  fill: "w-full",
};

const LARGE: (keyof typeof SIZES)[] = ["md", "lg", "fill"];

/**
 * A post's media as a 9:16 tile — the vertical frame is the shape of everything
 * this product publishes, so it stays that shape even for a photo or no media.
 */
export function Thumb({ media, size = "sm", className }: { media: Media; size?: keyof typeof SIZES; className?: string }) {
  const PlaceholderIcon = !media ? Type : media.kind === "video" ? Film : ImageIcon;
  return (
    <span
      className={cn(
        "relative block aspect-[9/16] shrink-0 overflow-hidden rounded-xs bg-wash-2 text-ink-3",
        SIZES[size],
        className,
      )}
    >
      {media?.thumbUrl ? (
        // Signed, short-lived storage URLs: not something next/image can cache or optimise.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={media.thumbUrl} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
      ) : (
        <span className="absolute inset-0 grid place-items-center">
          <PlaceholderIcon className={LARGE.includes(size) ? "size-5" : "size-3.5"} aria-hidden />
        </span>
      )}
      {media?.kind === "video" && media.durationMs && LARGE.includes(size) ? (
        <span className="numerals absolute right-0.5 bottom-0.5 rounded-xs bg-ink/80 px-1 text-[12px] leading-4 text-paper">
          {formatDuration(media.durationMs)}
        </span>
      ) : null}
    </span>
  );
}
