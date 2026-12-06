import "server-only";

import { lang } from "next/root-params";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/domain";
import { translatorFor, type Translate } from "./index";

/** The locale of the page being rendered, from the `[lang]` segment of its URL. */
export async function getLocale(): Promise<Locale> {
  const value = await lang();
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Translator for Server Components. Client Components use `useI18n()` instead. */
export async function getI18n(): Promise<{ locale: Locale; t: Translate }> {
  const locale = await getLocale();
  return { locale, t: translatorFor(locale) };
}
