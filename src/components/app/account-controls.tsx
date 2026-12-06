"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/app/confirm-button";
import { useActionError } from "@/components/app/use-action-error";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { LineBullet } from "@/components/ui/line-bullet";
import { addSandboxAccountAction, connectTelegramAction, disconnectAccountAction } from "@/lib/actions/accounts";
import { PROVIDERS } from "@/lib/domain";

export function DisconnectButton({ slug, accountId, name }: { slug: string; accountId: string; name: string }) {
  const { t } = useI18n();
  const errorText = useActionError("accounts.errors");
  return (
    <ConfirmButton
      variant="ghost"
      size="sm"
      title={t("common.disconnect")}
      text={t("accounts.disconnectConfirm", { name })}
      confirmLabel={t("common.disconnect")}
      onConfirm={async () => {
        const result = await disconnectAccountAction(slug, accountId);
        if (result.ok) toast.success(t("accounts.disconnected"));
        else toast.error(errorText(result));
        return result.ok;
      }}
    >
      {t("common.disconnect")}
    </ConfirmButton>
  );
}

export function TelegramConnectButton({ slug, label }: { slug: string; label: string }) {
  const { t } = useI18n();
  const errorText = useActionError("accounts.errors");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(form: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await connectTelegramAction(slug, {
        token: String(form.get("token") ?? ""),
        channel: String(form.get("channel") ?? ""),
      });
      if (result.ok) {
        setOpen(false);
        toast.success(t("accounts.connectedToast", { name: result.name }));
      } else {
        setError(errorText(result));
      }
    });
  }

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setError(null);
        }}
        title={t("accounts.telegram.title")}
        closeLabel={t("common.close")}
      >
        <form action={submit} className="space-y-4">
          <Field label={t("accounts.telegram.token")} hint={t("accounts.telegram.tokenHint")}>
            {(id) => (
              // A bot token is a credential: keep it out of autofill and off the screen.
              <Input id={id} name="token" type="password" autoComplete="off" spellCheck={false} required />
            )}
          </Field>
          <Field label={t("accounts.telegram.channel")}>
            {(id) => (
              <Input
                id={id}
                name="channel"
                autoComplete="off"
                spellCheck={false}
                placeholder={t("accounts.telegram.channelPlaceholder")}
                required
              />
            )}
          </Field>
          {error ? (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {t("accounts.telegram.submit")}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

export function SandboxButtons({ slug }: { slug: string }) {
  const { locale, t } = useI18n();
  const errorText = useActionError("accounts.errors");
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex flex-wrap gap-2">
      {PROVIDERS.map((provider) => (
        <Button
          key={provider}
          size="sm"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await addSandboxAccountAction(slug, provider, locale);
              if (result.ok) toast.success(t("accounts.connectedToast", { name: result.name }));
              else toast.error(errorText(result));
            })
          }
        >
          <LineBullet provider={provider} size="sm" />
          {t(`providers.${provider}`)}
        </Button>
      ))}
    </div>
  );
}
