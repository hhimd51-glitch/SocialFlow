"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/panel";
import { signIn, signInLocal, signUp } from "@/lib/actions/auth";
import { translateDynamic } from "@/lib/i18n";

type Props = {
  variant: "login" | "signup";
  mode: "supabase" | "local" | "unconfigured";
  next?: string;
  /** An error code handed over in the URL, e.g. after an expired confirmation link. */
  initialError?: string;
};

export function AuthForm({ variant, mode, next, initialError }: Props) {
  const { locale, t } = useI18n();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const errorText = error ? (translateDynamic(t, `auth.errors.${error}`) ?? t("auth.errors.generic")) : null;
  const query = next ? `?next=${encodeURIComponent(next)}` : "";

  if (mode === "unconfigured") {
    return (
      <>
        <h1 className="heading text-[2.25rem]">{t("errors.setupTitle")}</h1>
        <Notice tone="warn" className="mt-4">
          {t("auth.unconfigured")}
        </Notice>
      </>
    );
  }

  function submit(form: FormData) {
    const email = String(form.get("email") ?? "");
    const input = {
      email,
      password: String(form.get("password") ?? ""),
      name: String(form.get("name") ?? "") || undefined,
      locale,
      next,
    };
    setError(null);
    startTransition(async () => {
      // On success these actions redirect, and there is no result to read.
      const result =
        mode === "local" ? await signInLocal(input) : variant === "login" ? await signIn(input) : await signUp(input);
      if (!result) return;
      if (!result.ok) setError(result.error);
      else if ("checkEmail" in result && result.checkEmail) setSentTo(email);
    });
  }

  if (sentTo) {
    return (
      <>
        <h1 className="heading text-[2.25rem]">{t("auth.signupTitle")}</h1>
        <Notice tone="ok" className="mt-4 text-base">
          {t("auth.checkEmail", { email: sentTo })}
        </Notice>
      </>
    );
  }

  const local = mode === "local";
  const title = local ? t("auth.localTitle") : variant === "login" ? t("auth.loginTitle") : t("auth.signupTitle");

  return (
    <>
      <h1 className="heading text-[2.25rem]">{title}</h1>
      {local ? <p className="mt-2 text-ink-2">{t("auth.localHint")}</p> : null}

      <form action={submit} className="mt-6 space-y-4">
        {local || variant === "signup" ? (
          <Field label={t("auth.name")} aside={local ? t("common.optional") : undefined}>
            {(id) => <Input id={id} name="name" autoComplete="name" maxLength={80} required={!local} />}
          </Field>
        ) : null}
        <Field label={t("auth.email")}>
          {(id) => (
            <Input
              id={id}
              name="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              defaultValue={local ? "demo@socialflow.local" : undefined}
              aria-invalid={error === "invalid_email" || undefined}
            />
          )}
        </Field>
        {local ? null : (
          <Field label={t("auth.password")}>
            {(id) => (
              <Input
                id={id}
                name="password"
                type="password"
                autoComplete={variant === "login" ? "current-password" : "new-password"}
                minLength={variant === "signup" ? 8 : undefined}
                required
              />
            )}
          </Field>
        )}

        {errorText ? (
          <p role="alert" className="text-sm text-bad">
            {errorText}
          </p>
        ) : null}

        <Button type="submit" variant="primary" className="w-full" disabled={pending}>
          {local ? t("auth.localSubmit") : variant === "login" ? t("auth.submitLogin") : t("auth.submitSignup")}
        </Button>
      </form>

      {local ? null : (
        <p className="mt-5 text-ink-2">
          {variant === "login" ? t("auth.noAccount") : t("auth.haveAccount")}{" "}
          <Link
            href={`/${locale}/${variant === "login" ? "signup" : "login"}${query}`}
            className="font-semibold text-ink underline underline-offset-2"
          >
            {variant === "login" ? t("auth.toSignup") : t("auth.toLogin")}
          </Link>
        </p>
      )}
    </>
  );
}
