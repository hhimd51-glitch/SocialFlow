import type { Metadata } from "next";
import { Suspense } from "react";
import { AcceptInviteButton } from "@/components/app/settings-forms";
import { Wordmark } from "@/components/app/wordmark";
import { ButtonLink } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/panel";
import { getCurrentUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { DEFAULT_LOCALE, isLocale } from "@/lib/domain";
import { translatorFor } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { findInvite } from "@/lib/services/workspaces";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("invite.accept") };
}

type Params = PageProps<"/[lang]/invite/[token]">["params"];

async function Invite({ params }: { params: Params }) {
  const { lang, token } = await params;
  const locale = isLocale(lang) ? lang : DEFAULT_LOCALE;
  const t = translatorFor(locale);

  // The session first: looking up the invite is request-time work.
  const user = await getCurrentUser();
  const invite = /^[A-Za-z0-9_-]{16,}$/.test(token) ? await findInvite(await getDb(), token) : null;

  if (!invite) {
    return (
      <>
        <h1 className="heading text-[2.25rem]">{t("invite.invalid")}</h1>
        <ButtonLink href={`/${locale}`} className="mt-6">
          {t("errors.home")}
        </ButtonLink>
      </>
    );
  }

  const next = encodeURIComponent(`/${locale}/invite/${token}`);
  return (
    <>
      <h1 className="heading text-[2.25rem]">{t("invite.title", { name: invite.workspace.name })}</h1>
      <p className="mt-2 text-ink-2">{t("invite.text", { role: t(`settings.roles.${invite.role}`) })}</p>
      <div className="mt-6">
        {user ? (
          <AcceptInviteButton token={token} />
        ) : (
          <>
            <p className="mb-3 text-ink-2">{t("invite.signInFirst")}</p>
            <div className="flex flex-wrap gap-2">
              <ButtonLink href={`/${locale}/login?next=${next}`} variant="primary">
                {t("landing.signIn")}
              </ButtonLink>
              <ButtonLink href={`/${locale}/signup?next=${next}`}>{t("landing.signUp")}</ButtonLink>
            </div>
          </>
        )}
      </div>
    </>
  );
}

export default function InvitePage({ params }: PageProps<"/[lang]/invite/[token]">) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 py-10">
      <Wordmark />
      <main className="my-auto py-10">
        <Suspense
          fallback={
            <div className="space-y-4">
              <Skeleton className="h-10 w-72" />
              <Skeleton className="h-6 w-56" />
              <Skeleton className="h-10 w-40" />
            </div>
          }
        >
          <Invite params={params} />
        </Suspense>
      </main>
    </div>
  );
}
