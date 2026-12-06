"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { seedDemoAction } from "@/lib/actions/demo";
import { translateDynamic } from "@/lib/i18n";

export function DemoButton({ slug }: { slug: string }) {
  const { locale, t } = useI18n();
  const [pending, startTransition] = useTransition();

  return (
    <Button
      variant="secondary"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await seedDemoAction(slug, locale);
          if (result.ok) toast.success(t("overview.demo.done"));
          else toast.error(translateDynamic(t, `accounts.errors.${result.error}`) ?? t("common.error"));
        })
      }
    >
      {pending ? t("overview.demo.working") : t("overview.demo.button")}
    </Button>
  );
}
