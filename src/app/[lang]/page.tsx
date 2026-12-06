import { Suspense } from "react";
import { DayRail, type RailLine } from "@/components/app/day-rail";
import { LanguageSwitch } from "@/components/app/language-switch";
import { Wordmark } from "@/components/app/wordmark";
import { ButtonLink } from "@/components/ui/button";
import { getSessionUser } from "@/lib/auth/session";
import { PROVIDERS, type TargetStatus } from "@/lib/domain";
import type { Translate } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { formatMinuteOfDay } from "@/lib/time";

/** A made-up day for the picture on the landing page: three posts on each of the four lines. */
function sampleDay(t: Translate): { lines: RailLine[]; nowMinute: number } {
  const stops: { minute: number; status: TargetStatus; title: string }[] = [
    { minute: 9 * 60, status: "published", title: t("landing.sample.morning") },
    { minute: 13 * 60 + 30, status: "publishing", title: t("landing.sample.noon") },
    { minute: 19 * 60, status: "scheduled", title: t("landing.sample.evening") },
  ];
  const lines = PROVIDERS.map((provider) => ({
    id: provider,
    provider,
    name: t(`providers.${provider}`),
    freeSlots: [],
    stops: stops.map((stop) => ({
      id: `${provider}-${stop.minute}`,
      minuteOfDay: stop.minute,
      status: stop.status,
      label: `${formatMinuteOfDay(stop.minute)} — ${stop.title} — ${t(`status.target.${stop.status}`)}`,
    })),
  }));
  return { lines, nowMinute: 13 * 60 + 31 };
}

/** Swaps the sign-in links for a way back into the app once the visitor has a session. */
async function HeaderActions({ fallback }: { fallback: React.ReactNode }) {
  const [{ locale, t }, user] = await Promise.all([getI18n(), getSessionUser()]);
  if (!user) return fallback;
  return (
    <ButtonLink href={`/${locale}/onboarding`} variant="primary" size="sm">
      {t("landing.openApp")}
    </ButtonLink>
  );
}

export default async function LandingPage() {
  const { locale, t } = await getI18n();
  const day = sampleDay(t);
  const points = ["queue", "drive", "inbox"] as const;

  const signIn = (
    <ButtonLink href={`/${locale}/login`} variant="secondary" size="sm">
      {t("landing.signIn")}
    </ButtonLink>
  );

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-5 sm:px-8">
      <header className="flex items-center justify-between gap-4 py-5">
        <Wordmark />
        <div className="flex items-center gap-3">
          <LanguageSwitch className="max-sm:hidden" />
          <Suspense fallback={signIn}>
            <HeaderActions fallback={signIn} />
          </Suspense>
        </div>
      </header>

      <main className="flex-1">
        <section className="pt-10 pb-12 sm:pt-16">
          <h1 className="heading max-w-[14ch] text-[clamp(3rem,9vw,6.25rem)] text-balance">{t("landing.title")}</h1>
          <p className="mt-5 max-w-[56ch] text-lg text-ink-2">{t("landing.lead")}</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <ButtonLink href={`/${locale}/signup`} variant="signal">
              {t("landing.signUp")}
            </ButtonLink>
            <ButtonLink href={`/${locale}/login`} variant="ghost">
              {t("landing.signIn")}
            </ButtonLink>
          </div>
        </section>

        <figure className="rounded-lg border border-line bg-paper px-4 pt-3 pb-4 sm:px-6">
          <DayRail lines={day.lines} nowMinute={day.nowMinute} freeSlotLabel={t("overview.slotFree")} />
          <figcaption className="mt-3 border-t border-line pt-3 text-sm text-ink-3">{t("landing.railCaption")}</figcaption>
        </figure>

        <section className="grid gap-x-10 gap-y-8 py-14 md:grid-cols-3">
          {points.map((point) => (
            <div key={point}>
              <h2 className="text-lg font-bold">{t(`landing.points.${point}.title`)}</h2>
              <p className="mt-1.5 max-w-[42ch] text-ink-2">{t(`landing.points.${point}.text`)}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="flex items-center justify-between gap-4 border-t border-line py-5 text-sm text-ink-3">
        <span>SocialFlow</span>
        <LanguageSwitch />
      </footer>
    </div>
  );
}
