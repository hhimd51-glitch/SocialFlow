"use client";

import { useState, useTransition } from "react";
import { useI18n } from "@/components/i18n-provider";
import { TimezoneSelect } from "@/components/app/timezone-select";
import { Button, ButtonLink } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { createWorkspaceAction } from "@/lib/actions/workspaces";
import { translateDynamic } from "@/lib/i18n";

export function WorkspaceForm({ zones, cancelHref }: { zones: string[]; cancelHref?: string }) {
  const { locale, t } = useI18n();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(form: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await createWorkspaceAction(
        { name: String(form.get("name") ?? ""), timezone: String(form.get("timezone") ?? "") },
        locale,
      );
      if (result && !result.ok) setError(result.error);
    });
  }

  const message = (code: string) => translateDynamic(t, `onboarding.errors.${code}`) ?? t("common.error");

  return (
    <form action={submit} className="mt-6 space-y-4">
      <Field label={t("onboarding.name")} error={error === "name_required" ? message(error) : undefined}>
        {(id) => (
          <Input
            id={id}
            name="name"
            required
            maxLength={80}
            placeholder={t("onboarding.namePlaceholder")}
            aria-invalid={error === "name_required" || undefined}
          />
        )}
      </Field>
      <Field
        label={t("onboarding.timezone")}
        hint={t("onboarding.timezoneHint")}
        error={error === "timezone_invalid" ? message(error) : undefined}
      >
        {(id) => <TimezoneSelect id={id} name="timezone" zones={zones} invalid={error === "timezone_invalid"} />}
      </Field>
      {error && error !== "name_required" && error !== "timezone_invalid" ? (
        <p role="alert" className="text-sm text-bad">
          {message(error)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button type="submit" variant="primary" disabled={pending}>
          {t("onboarding.submit")}
        </Button>
        {cancelHref ? (
          <ButtonLink href={cancelHref} variant="ghost">
            {t("common.cancel")}
          </ButtonLink>
        ) : null}
      </div>
    </form>
  );
}
