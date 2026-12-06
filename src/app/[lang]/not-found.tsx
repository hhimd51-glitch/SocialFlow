import { Wordmark } from "@/components/app/wordmark";
import { ButtonLink } from "@/components/ui/button";
import { getI18n } from "@/lib/i18n/server";

export default async function NotFound() {
  const { locale, t } = await getI18n();
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 py-10">
      <Wordmark />
      <main className="my-auto py-10">
        <p className="numerals text-[4.5rem] leading-none font-bold text-line-strong">404</p>
        <h1 className="heading mt-3 text-[2.25rem]">{t("errors.notFoundTitle")}</h1>
        <p className="mt-2 text-ink-2">{t("errors.notFoundText")}</p>
        <ButtonLink href={`/${locale}`} variant="primary" className="mt-6">
          {t("errors.home")}
        </ButtonLink>
      </main>
    </div>
  );
}
