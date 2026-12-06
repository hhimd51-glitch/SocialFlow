"use client";

import { Check, CornerDownRight, RefreshCw, Undo2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useActionError } from "@/components/app/use-action-error";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { LineBullet } from "@/components/ui/line-bullet";
import { refreshInboxAction, replyInboxAction, setInboxStatusAction } from "@/lib/actions/inbox";
import type { InboxKind, InboxStatus, ProviderId } from "@/lib/domain";
import { cn } from "@/lib/utils";

/** An inbox item with its times already formatted on the server, in the workspace time zone. */
export type InboxItem = {
  id: string;
  kind: InboxKind;
  status: InboxStatus;
  provider: ProviderId;
  accountName: string;
  authorName: string;
  body: string;
  sentAt: string;
  contextTitle: string | null;
  contextUrl: string | null;
  canReply: boolean;
  replies: { id: string; body: string; sentAt: string }[];
};

export function RefreshInboxButton({ slug }: { slug: string }) {
  const { t } = useI18n();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await refreshInboxAction(slug);
          if (result.ok) toast.success(t("inbox.refreshed"));
          else toast.error(t("common.error"));
        })
      }
    >
      <RefreshCw className={cn(pending && "animate-spin")} aria-hidden />
      {t("inbox.refresh")}
    </Button>
  );
}

function Item({ slug, item, canEdit }: { slug: string; item: InboxItem; canEdit: boolean }) {
  const { t } = useI18n();
  const errorText = useActionError("inbox.errors");
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const [pending, startTransition] = useTransition();

  function send() {
    startTransition(async () => {
      const result = await replyInboxAction(slug, item.id, text);
      if (result.ok) {
        setText("");
        setReplying(false);
        toast.success(t("inbox.sent"));
      } else {
        toast.error(errorText(result), { duration: 8000 });
      }
    });
  }

  function mark(status: InboxStatus) {
    startTransition(async () => {
      const result = await setInboxStatusAction(slug, item.id, status);
      if (!result.ok) toast.error(errorText(result));
    });
  }

  return (
    <li className="px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-3">
        <LineBullet provider={item.provider} size="sm" />
        <span className="font-semibold text-ink-2">{item.accountName}</span>
        <span>{t(`inbox.kinds.${item.kind}`)}</span>
        {item.contextTitle ? (
          <span className="min-w-0 truncate">
            {t("inbox.onPost")}{" "}
            {item.contextUrl ? (
              <a href={item.contextUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                {item.contextTitle}
              </a>
            ) : (
              item.contextTitle
            )}
          </span>
        ) : null}
        <span className="numerals ml-auto text-[1rem]">{item.sentAt}</span>
      </div>

      <p className="mt-1.5 font-semibold">{item.authorName}</p>
      <p className="max-w-[72ch] break-words whitespace-pre-wrap">{item.body}</p>

      {item.replies.length > 0 ? (
        <ul className="mt-2.5 space-y-2">
          {item.replies.map((reply) => (
            <li key={reply.id} className="flex gap-2">
              <CornerDownRight className="mt-1 size-4 shrink-0 text-ink-3" aria-hidden />
              <div className="min-w-0 rounded-md bg-wash px-3 py-2">
                <p className="text-sm text-ink-3">
                  <span className="font-semibold text-ink-2">{t("inbox.you")}</span>
                  <span className="numerals ml-2 text-[1rem]">{reply.sentAt}</span>
                </p>
                <p className="max-w-[72ch] break-words whitespace-pre-wrap">{reply.body}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {canEdit ? (
        replying ? (
          <form
            className="mt-3 max-w-2xl"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            <Textarea
              aria-label={t("inbox.reply")}
              className="min-h-20"
              value={text}
              autoFocus
              placeholder={t("inbox.replyPlaceholder")}
              onChange={(event) => setText(event.target.value)}
            />
            <div className="mt-2 flex gap-2">
              <Button type="submit" variant="primary" size="sm" disabled={pending || text.trim() === ""}>
                {t("inbox.send")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setReplying(false)}>
                {t("common.cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {item.canReply ? (
              <Button size="sm" onClick={() => setReplying(true)}>
                {t("inbox.reply")}
              </Button>
            ) : null}
            {item.status === "open" ? (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => mark("done")}>
                <Check aria-hidden />
                {t("inbox.markDone")}
              </Button>
            ) : (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => mark("open")}>
                <Undo2 aria-hidden />
                {t("inbox.markOpen")}
              </Button>
            )}
          </div>
        )
      ) : null}
    </li>
  );
}

export function InboxList({ slug, items, canEdit }: { slug: string; items: InboxItem[]; canEdit: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((item) => (
        <Item key={item.id} slug={slug} item={item} canEdit={canEdit} />
      ))}
    </ul>
  );
}
