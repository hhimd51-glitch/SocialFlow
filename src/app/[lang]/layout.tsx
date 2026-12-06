import "@fontsource/fira-sans/400.css";
import "@fontsource/fira-sans/600.css";
import "@fontsource/fira-sans-extra-condensed/500.css";
import "@fontsource/fira-sans-extra-condensed/600.css";
import "../globals.css";

import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { I18nProvider } from "@/components/i18n-provider";
import { Toaster } from "@/components/ui/toaster";
import { SUPPORTED_LOCALES, isLocale } from "@/lib/domain";
import { getDictionary, translatorFor } from "@/lib/i18n";

/**
 * The root layout lives under `[lang]`, so the language is part of every URL
 * and each locale gets its own prerendered shell. src/proxy.ts adds the prefix
 * for requests that come without one.
 */

export function generateStaticParams() {
  return SUPPORTED_LOCALES.map((lang) => ({ lang }));
}

export async function generateMetadata({ params }: LayoutProps<"/[lang]">): Promise<Metadata> {
  const { lang } = await params;
  if (!isLocale(lang)) return {};
  const t = translatorFor(lang);
  return {
    title: { default: `SocialFlow — ${t("landing.title")}`, template: "%s — SocialFlow" },
    description: t("landing.lead"),
    applicationName: "SocialFlow",
  };
}

export const viewport: Viewport = {
  themeColor: "#0e1a2b",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children, params }: LayoutProps<"/[lang]">) {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();

  return (
    <html lang={lang}>
      <body className="min-h-dvh antialiased">
        <I18nProvider locale={lang} dictionary={getDictionary(lang)}>
          {children}
          <Toaster />
        </I18nProvider>
      </body>
    </html>
  );
}
