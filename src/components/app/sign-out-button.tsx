"use client";

import { LogOut } from "lucide-react";
import { useTransition } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { signOut } from "@/lib/actions/auth";

export function SignOutButton() {
  const { locale, t } = useI18n();
  const [pending, startTransition] = useTransition();
  return (
    <Button variant="ghost" size="sm" disabled={pending} onClick={() => startTransition(() => signOut(locale))}>
      <LogOut aria-hidden />
      {t("nav.signOut")}
    </Button>
  );
}
