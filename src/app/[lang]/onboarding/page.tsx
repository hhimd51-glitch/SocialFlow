import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SignOutButton } from "@/components/app/sign-out-button";
import { Wordmark } from "@/components/app/wordmark";
import { WorkspaceForm } from "@/components/app/workspace-form";
import { Skeleton } from "@/components/ui/panel";
import { getCurrentUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { listWorkspacesOf } from "@/lib/services/workspaces";
import { listTimeZones } from "@/lib/timezones";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("onboarding.title") };
}

/**
 * Doubles as the "where do I go after signing in" page: someone who already
 * has a workspace is sent straight to it, unless they asked for a new one.
 */
async function Onboarding({ searchParams }: { searchParams: PageProps<"/[lang]/onboarding">["searchParams"] }) {
  const [{ locale, t }, query, user] = await Promise.all([getI18n(), searchParams, getCurrentUser()]);
  if (!user) redirect(`/${locale}/login`);

  const spaces = await listWorkspacesOf(await getDb(), user.id);
  const wantsNew = query.new !== undefined;
  if (spaces.length > 0 && !wantsNew) redirect(`/${locale}/w/${spaces[0].slug}`);

  return (
    <>
      <h1 className="heading text-[2.25rem]">{t("onboarding.title")}</h1>
      <p className="mt-2 text-ink-2">{t("onboarding.hint")}</p>
      <WorkspaceForm zones={listTimeZones()} cancelHref={spaces[0] ? `/${locale}/w/${spaces[0].slug}` : undefined} />
    </>
  );
}

export default function OnboardingPage({ searchParams }: PageProps<"/[lang]/onboarding">) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 py-10">
      <div className="flex items-center justify-between gap-4">
        <Wordmark />
        <SignOutButton />
      </div>
      <main className="my-auto py-10">
        <Suspense
          fallback={
            <div className="space-y-4">
              <Skeleton className="h-10 w-72" />
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
              <Skeleton className="h-10 w-48" />
            </div>
          }
        >
          <Onboarding searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
