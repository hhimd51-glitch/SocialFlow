"use client";

import { EllipsisVertical, ExternalLink, Plus, Trash2 } from "lucide-react";
import { useLayoutEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Menu, MenuItem, MenuLink } from "@/components/ui/menu";
import { Thumb } from "@/components/ui/thumb";
import { deleteMediaAction, listMediaAction } from "@/lib/actions/media";
import { formatBytes, formatDuration } from "@/lib/format";
import type { MediaView } from "@/lib/services/media";

export function MediaLibrary({
  slug,
  initial,
  pageSize,
  canEdit,
}: {
  slug: string;
  /** The newest page, rendered by the server and replaced whenever the library changes. */
  initial: MediaView[];
  pageSize: number;
  canEdit: boolean;
}) {
  const { locale, t } = useI18n();
  const base = `/${locale}/w/${slug}`;
  const [older, setOlder] = useState<MediaView[]>([]);
  const [exhausted, setExhausted] = useState(false);
  const [removed, setRemoved] = useState<string[]>([]);
  const [preview, setPreview] = useState<MediaView | null>(null);
  const [deleting, setDeleting] = useState<MediaView | null>(null);
  const [pending, startTransition] = useTransition();

  // Dialogs should not survive the page being put away and brought back.
  useLayoutEffect(
    () => () => {
      setPreview(null);
      setDeleting(null);
    },
    [],
  );

  const seen = new Set(initial.map((item) => item.id));
  const items = [...initial, ...older.filter((item) => !seen.has(item.id))].filter((item) => !removed.includes(item.id));
  const last = items[items.length - 1];
  const mayHaveMore = !exhausted && initial.length >= pageSize;

  function loadMore() {
    if (!last) return;
    startTransition(async () => {
      const result = await listMediaAction(slug, last.createdAt);
      if (!result.ok) return;
      setOlder((current) => [...current, ...result.items]);
      if (result.items.length < pageSize) setExhausted(true);
    });
  }

  function confirmDelete(item: MediaView) {
    startTransition(async () => {
      const result = await deleteMediaAction(slug, item.id);
      if (result.ok) {
        setRemoved((current) => [...current, item.id]);
        toast.success(t("media.deleted"));
      } else {
        toast.error(result.error === "in_use" ? t("media.inUse") : t("common.error"));
      }
      setDeleting(null);
    });
  }

  return (
    <>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-x-3 gap-y-5">
        {items.map((item) => (
          <li key={item.id} className="min-w-0">
            <button
              type="button"
              onClick={() => setPreview(item)}
              aria-label={t("media.preview", { name: item.originalName })}
              className="block w-full overflow-hidden rounded-md border border-line bg-paper transition-colors hover:border-ink-3"
            >
              <Thumb media={item} size="fill" className="rounded-none" />
            </button>
            <div className="mt-1.5 flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold" title={item.originalName}>
                  {item.originalName}
                </p>
                <p className="flex gap-2 text-xs text-ink-3">
                  {item.durationMs ? <span>{formatDuration(item.durationMs)}</span> : null}
                  <span>{formatBytes(item.sizeBytes, locale)}</span>
                </p>
                {item.source === "drive" ? <p className="text-xs text-ink-3">{t("media.source.drive")}</p> : null}
              </div>
              <Menu
                trigger={
                  <button
                    type="button"
                    aria-label={t("media.actions", { name: item.originalName })}
                    className="grid size-7 shrink-0 place-items-center rounded-sm text-ink-3 hover:bg-wash-2 hover:text-ink"
                  >
                    <EllipsisVertical className="size-4" aria-hidden />
                  </button>
                }
              >
                {canEdit ? (
                  <MenuLink href={`${base}/posts/new?media=${item.id}`}>
                    <Plus aria-hidden />
                    {t("media.newPost")}
                  </MenuLink>
                ) : null}
                {item.url ? (
                  <MenuItem asChild>
                    <a href={item.url} target="_blank" rel="noreferrer">
                      <ExternalLink aria-hidden />
                      {t("common.open")}
                    </a>
                  </MenuItem>
                ) : null}
                {canEdit ? (
                  <MenuItem tone="danger" onSelect={() => setDeleting(item)}>
                    <Trash2 aria-hidden />
                    {t("common.delete")}
                  </MenuItem>
                ) : null}
              </Menu>
            </div>
          </li>
        ))}
      </ul>

      {mayHaveMore ? (
        <div className="mt-6">
          <Button disabled={pending} onClick={loadMore}>
            {t("media.more")}
          </Button>
        </div>
      ) : null}

      <Dialog
        open={preview !== null}
        onOpenChange={(open) => !open && setPreview(null)}
        title={preview?.originalName ?? ""}
        closeLabel={t("common.close")}
        size="lg"
      >
        {preview?.url ? (
          preview.kind === "video" ? (
            <video
              key={preview.id}
              src={preview.url}
              poster={preview.thumbUrl ?? undefined}
              controls
              playsInline
              className="mx-auto max-h-[68dvh] rounded-sm bg-ink"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- a signed, short-lived storage URL
            <img src={preview.url} alt={preview.originalName} className="mx-auto max-h-[68dvh] rounded-sm" />
          )
        ) : null}
      </Dialog>

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("media.deleteConfirm")}
        description={deleting?.originalName}
        closeLabel={t("common.close")}
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDeleting(null)}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" disabled={pending} onClick={() => deleting && confirmDelete(deleting)}>
            {t("common.delete")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
