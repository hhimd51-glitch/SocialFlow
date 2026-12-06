"use client";

import { useEffect } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60dvh] w-full max-w-md flex-col justify-center px-4 py-10">
      <h1 className="heading text-[2.25rem]">{t("errors.crashTitle")}</h1>
      <p className="mt-2 text-ink-2">{t("errors.crashText")}</p>
      <Button variant="primary" className="mt-6 self-start" onClick={() => retry()}>
        {t("errors.reload")}
      </Button>
    </div>
  );
}
