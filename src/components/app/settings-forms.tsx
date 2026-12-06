"use client";

import { Check, Copy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/app/confirm-button";
import { TimezoneSelect } from "@/components/app/timezone-select";
import { useActionError } from "@/components/app/use-action-error";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import {
  acceptInviteAction,
  createInviteAction,
  deleteWorkspaceAction,
  removeMemberAction,
  updateWorkspaceAction,
} from "@/lib/actions/workspaces";
import type { Role } from "@/lib/domain";

export function WorkspaceSettingsForm({
  slug,
  name,
  timezone,
  zones,
  canAdmin,
}: {
  slug: string;
  name: string;
  timezone: string;
  zones: string[];
  canAdmin: boolean;
}) {
  const { t } = useI18n();
  const errorText = useActionError("settings.errors");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(form: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await updateWorkspaceAction(slug, {
        name: String(form.get("name") ?? ""),
        timezone: String(form.get("timezone") ?? ""),
      });
      if (result.ok) toast.success(t("common.saved"));
      else setError(errorText(result));
    });
  }

  return (
    <form action={save} className="max-w-xl space-y-4">
      <Field label={t("settings.name")}>
        {(id) => <Input id={id} name="name" defaultValue={name} maxLength={80} required disabled={!canAdmin} />}
      </Field>
      <Field label={t("settings.timezone")} hint={t("onboarding.timezoneHint")}>
        {(id) =>
          canAdmin ? (
            <TimezoneSelect id={id} name="timezone" zones={zones} defaultValue={timezone} />
          ) : (
            <Input id={id} value={timezone.replaceAll("_", " ")} disabled readOnly />
          )
        }
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}
      {canAdmin ? (
        <Button type="submit" variant="primary" disabled={pending}>
          {t("common.save")}
        </Button>
      ) : null}
    </form>
  );
}

export function RemoveMemberButton({
  slug,
  userId,
  name,
  self,
}: {
  slug: string;
  userId: string;
  name: string;
  /** The member is the person looking at the page: removing means leaving. */
  self: boolean;
}) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const errorText = useActionError("settings.errors");
  return (
    <ConfirmButton
      variant="ghost"
      size="sm"
      title={t("settings.removeMember")}
      text={t("settings.removeMemberConfirm", { name })}
      confirmLabel={t("settings.removeMember")}
      onConfirm={async () => {
        const result = await removeMemberAction(slug, userId);
        if (!result.ok) {
          toast.error(errorText(result));
          return false;
        }
        toast.success(t("settings.memberRemoved"));
        // Having left, there is nothing more to see here.
        if (result.left || self) router.push(`/${locale}/onboarding`);
        return true;
      }}
    >
      {t("settings.removeMember")}
    </ConfirmButton>
  );
}

const INVITE_ROLES: Exclude<Role, "owner">[] = ["editor", "admin", "viewer"];

export function InviteForm({ slug }: { slug: string }) {
  const { locale, t } = useI18n();
  const errorText = useActionError("settings.errors");
  const [role, setRole] = useState<Exclude<Role, "owner">>("editor");
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  function create() {
    startTransition(async () => {
      const result = await createInviteAction(slug, role);
      if (!result.ok) {
        toast.error(errorText(result));
        return;
      }
      setCopied(false);
      setLink(`${window.location.origin}/${locale}/invite/${result.token}`);
    });
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // Clipboard access can be refused; the link stays selectable in the field.
    }
  }

  return (
    <div className="max-w-xl space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("settings.inviteRole")} hint={t(`settings.roleHints.${role}`)} className="min-w-52 flex-1">
          {(id) => (
            <Select id={id} value={role} onChange={(event) => setRole(event.target.value as Exclude<Role, "owner">)}>
              {INVITE_ROLES.map((option) => (
                <option key={option} value={option}>
                  {t(`settings.roles.${option}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <Button disabled={pending} onClick={create}>
        {t("settings.inviteCreate")}
      </Button>
      <p className="text-sm text-ink-3">{t("settings.inviteHint")}</p>

      {link ? (
        <div className="rounded-md border border-line bg-wash p-3">
          <p className="mb-2 text-sm font-semibold">{t("settings.inviteReady")}</p>
          <div className="flex gap-2">
            <Input
              readOnly
              value={link}
              aria-label={t("settings.inviteReady")}
              onFocus={(event) => event.target.select()}
              className="bg-paper"
            />
            <Button onClick={copy}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? t("common.copied") : t("common.copy")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function DeleteWorkspaceButton({ slug, name }: { slug: string; name: string }) {
  const { locale, t } = useI18n();
  const errorText = useActionError("settings.errors");
  const [typed, setTyped] = useState("");

  return (
    <ConfirmButton
      variant="danger"
      title={t("settings.deleteWorkspace")}
      text={t("settings.deleteHint")}
      confirmLabel={t("settings.deleteWorkspace")}
      canConfirm={typed.trim() === name}
      extra={
        <Field label={t("settings.deleteConfirmLabel")} className="mb-4">
          {(id) => (
            <Input id={id} value={typed} autoComplete="off" placeholder={name} onChange={(event) => setTyped(event.target.value)} />
          )}
        </Field>
      }
      onConfirm={async () => {
        // On success the action redirects away and there is no result to read.
        const result = await deleteWorkspaceAction(slug, typed, locale);
        if (result && !result.ok) {
          toast.error(errorText(result));
          return false;
        }
        return true;
      }}
    >
      {t("settings.deleteWorkspace")}
    </ConfirmButton>
  );
}

export function AcceptInviteButton({ token }: { token: string }) {
  const { locale, t } = useI18n();
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button
        variant="primary"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await acceptInviteAction(token, locale);
            if (result && !result.ok) setFailed(true);
          })
        }
      >
        {t("invite.accept")}
      </Button>
      {failed ? (
        <p role="alert" className="mt-3 text-sm text-bad">
          {t("invite.invalid")}
        </p>
      ) : null}
    </>
  );
}
