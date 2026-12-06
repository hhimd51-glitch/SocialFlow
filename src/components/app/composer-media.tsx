"use client";

import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Thumb } from "@/components/ui/thumb";
import { listMediaAction } from "@/lib/actions/media";
import { ACCEPT_ATTRIBUTE, MAX_UPLOAD_MB, uploadFile } from "@/lib/client/upload";
import { formatBytes, formatDuration } from "@/lib/format";
import type { MediaView } from "@/lib/services/media";
import { cn } from "@/lib/utils";

/** The post's file: drop one in, pick one from disk, or take one already in the media library. */
export function MediaField({
  slug,
  media,
  onChange,
}: {
  slug: string;
  media: MediaView | null;
  onChange: (media: MediaView | null) => void;
}) {
  const { locale, t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [library, setLibrary] = useState<MediaView[] | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [loading, startLoading] = useTransition();

  useLayoutEffect(() => () => setLibraryOpen(false), []);

  async function upload(file: File) {
    setError(null);
    setPercent(0);
    const outcome = await uploadFile(slug, file, (fraction) => setPercent(Math.round(fraction * 100)));
    setPercent(null);
    if (outcome.ok) onChange(outcome.media);
    else setError(t(`composer.errors.${outcome.error === "forbidden" ? "upload_failed" : outcome.error}`, { max: MAX_UPLOAD_MB }));
  }

  function openLibrary() {
    setLibraryOpen(true);
    startLoading(async () => {
      const result = await listMediaAction(slug);
      setLibrary(result.ok ? result.items : []);
    });
  }

  const picker = (
    <input
      ref={input}
      type="file"
      accept={ACCEPT_ATTRIBUTE}
      hidden
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void upload(file);
      }}
    />
  );

  const libraryDialog = (
    <Dialog
      open={libraryOpen}
      onOpenChange={setLibraryOpen}
      title={t("composer.libraryTitle")}
      closeLabel={t("common.close")}
      size="lg"
    >
      {library === null || loading ? (
        <p className="py-6 text-ink-3">{t("common.loading")}</p>
      ) : library.length === 0 ? (
        <p className="py-6 text-ink-3">{t("composer.libraryEmpty")}</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-3">
          {library.map((item) => (
            <li key={item.id} className="min-w-0">
              <button
                type="button"
                onClick={() => {
                  onChange(item);
                  setLibraryOpen(false);
                }}
                className="block w-full overflow-hidden rounded-md border border-line text-left transition-colors hover:border-ink"
              >
                <Thumb media={item} size="fill" className="rounded-none" />
                <span className="block truncate px-1.5 py-1 text-xs">{item.originalName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );

  const progress =
    percent !== null ? (
      <div className="mt-3">
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label={t("composer.uploading", { percent })}
          className="h-1.5 overflow-hidden rounded-full bg-wash-2"
        >
          <div className="h-full rounded-full bg-ink transition-[width]" style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-1 text-sm text-ink-3">{t("composer.uploading", { percent })}</p>
      </div>
    ) : null;

  const problem = error ? (
    <p role="alert" className="mt-3 text-sm text-bad">
      {error}
    </p>
  ) : null;

  if (media) {
    return (
      <div>
        {picker}
        {libraryDialog}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Thumb media={media} size="md" />
          <div className="min-w-0 flex-1 basis-40">
            <p className="truncate font-semibold" title={media.originalName}>
              {media.originalName}
            </p>
            <p className="flex gap-2 text-sm text-ink-3">
              {media.durationMs ? <span>{formatDuration(media.durationMs)}</span> : null}
              <span>{formatBytes(media.sizeBytes, locale)}</span>
              {media.width && media.height ? (
                <span>
                  {media.width}×{media.height}
                </span>
              ) : null}
            </p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={percent !== null} onClick={() => input.current?.click()}>
              {t("composer.replace")}
            </Button>
            <Button size="sm" variant="ghost" onClick={openLibrary}>
              {t("composer.fromLibrary")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
              {t("composer.removeMedia")}
            </Button>
          </div>
        </div>
        {progress}
        {problem}
      </div>
    );
  }

  return (
    <div>
      {picker}
      {libraryDialog}
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) void upload(file);
        }}
        className={cn(
          "rounded-md border-2 border-dashed px-4 py-7 text-center transition-colors",
          dragging ? "border-ink bg-wash" : "border-line-strong",
        )}
      >
        <p className="font-semibold">{t("composer.drop")}</p>
        <p className="mt-0.5 text-sm text-ink-3">{t("composer.formats")}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button disabled={percent !== null} onClick={() => input.current?.click()}>
            {t("composer.choose")}
          </Button>
          <Button variant="ghost" onClick={openLibrary}>
            {t("composer.fromLibrary")}
          </Button>
        </div>
      </div>
      {progress}
      {problem}
    </div>
  );
}
