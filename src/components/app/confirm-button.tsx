"use client";

import { useLayoutEffect, useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

/**
 * A button for actions that cannot be undone: it asks first, in a dialog that
 * says what will happen. `onConfirm` resolves to true when the dialog may close.
 */
export function ConfirmButton({
  children,
  title,
  text,
  confirmLabel,
  onConfirm,
  extra,
  canConfirm = true,
  ...button
}: {
  children: ReactNode;
  title: string;
  text?: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<boolean>;
  /** Extra content between the text and the buttons, e.g. a "type the name" field. */
  extra?: ReactNode;
  canConfirm?: boolean;
} & Omit<ComponentProps<typeof Button>, "onClick" | "title">) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  // A page kept alive in the background should not come back with a question still open.
  useLayoutEffect(() => () => setOpen(false), []);

  return (
    <>
      <Button {...button} onClick={() => setOpen(true)}>
        {children}
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title={title} description={text} closeLabel={t("common.close")}>
        {extra}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            disabled={pending || !canConfirm}
            onClick={() =>
              startTransition(async () => {
                if (await onConfirm()) setOpen(false);
              })
            }
          >
            {confirmLabel}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
