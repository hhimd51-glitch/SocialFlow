"use client";

import { Pencil, RotateCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/app/confirm-button";
import { useI18n } from "@/components/i18n-provider";
import { Button, ButtonLink } from "@/components/ui/button";
import { cancelPostAction, deletePostAction, retryTargetAction } from "@/lib/actions/posts";

export function PostActions({
  slug,
  postId,
  canEditContent,
  canCancel,
}: {
  slug: string;
  postId: string;
  /** Nothing has gone out yet, so the post can still be changed. */
  canEditContent: boolean;
  /** Something is still waiting on the schedule. */
  canCancel: boolean;
}) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const base = `/${locale}/w/${slug}`;

  return (
    <>
      {canEditContent ? (
        <ButtonLink href={`${base}/posts/${postId}/edit`}>
          <Pencil aria-hidden />
          {t("common.edit")}
        </ButtonLink>
      ) : null}
      {canCancel ? (
        <Button
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await cancelPostAction(slug, postId);
              if (result.ok) toast.success(t("posts.detail.cancelDone"));
              else toast.error(t("common.error"));
            })
          }
        >
          {t("posts.detail.cancel")}
        </Button>
      ) : null}
      <ConfirmButton
        variant="danger"
        title={t("posts.detail.delete")}
        text={t("posts.detail.deleteConfirm")}
        confirmLabel={t("common.delete")}
        onConfirm={async () => {
          const result = await deletePostAction(slug, postId);
          if (result.ok) {
            toast.success(t("posts.detail.deleted"));
            router.push(`${base}/posts`);
            return true;
          }
          toast.error(result.error === "busy" ? t("posts.detail.busy") : t("common.error"));
          return false;
        }}
      >
        <Trash2 aria-hidden />
        {t("common.delete")}
      </ConfirmButton>
    </>
  );
}

export function RetryButton({ slug, targetId }: { slug: string; targetId: string }) {
  const { t } = useI18n();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await retryTargetAction(slug, targetId);
          if (result.ok) toast.success(t("posts.detail.retryDone"));
          else toast.error(t("common.error"));
        })
      }
    >
      <RotateCw aria-hidden />
      {t("common.retry")}
    </Button>
  );
}
