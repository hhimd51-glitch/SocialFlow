import { redirect } from "next/navigation";
import { AuthForm } from "@/components/app/auth-form";
import { Skeleton } from "@/components/ui/panel";
import { safeNextPath } from "@/lib/actions/shared";
import { getSessionUser } from "@/lib/auth/session";
import { authMode } from "@/lib/env";
import { getLocale } from "@/lib/i18n/server";

type Search = Promise<Record<string, string | string[] | undefined>>;

/** The request-time part of the sign-in pages: who is asking, and how sign-in is configured. */
export async function AuthPanel({ variant, searchParams }: { variant: "login" | "signup"; searchParams: Search }) {
  const [locale, query, user] = await Promise.all([getLocale(), searchParams, getSessionUser()]);
  const next = typeof query.next === "string" ? query.next : undefined;
  if (user) redirect(safeNextPath(next, `/${locale}/onboarding`));

  return (
    <AuthForm
      variant={variant}
      mode={authMode()}
      next={next}
      initialError={typeof query.error === "string" ? query.error : undefined}
    />
  );
}

export function AuthSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-10 w-40" />
      <Skeleton className="h-16" />
      <Skeleton className="h-16" />
      <Skeleton className="h-10" />
    </div>
  );
}
