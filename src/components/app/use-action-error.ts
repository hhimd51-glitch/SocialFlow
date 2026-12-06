"use client";

import { useI18n } from "@/components/i18n-provider";
import { translateDynamic, type MessageKey } from "@/lib/i18n";

type Failure = { error: string; message?: string };

/**
 * Turns the error code a Server Function answered with into a sentence.
 * Looks in the given dictionary section first (`accounts.errors.<code>`),
 * then among the common ones, and falls back to a generic message.
 */
export function useActionError(scope?: string) {
  const { t } = useI18n();
  return (failure: Failure): string => {
    const params = { message: failure.message ?? "" };
    const scoped = scope ? translateDynamic(t, `${scope}.${failure.error}`, params) : null;
    if (scoped) return scoped;
    if (failure.error === "forbidden") return t("common.forbidden");
    if (failure.error === "notFound" || failure.error === "not_found") return t("common.notFound");
    return failure.message || t("common.error" satisfies MessageKey);
  };
}
