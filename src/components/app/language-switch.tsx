"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { useI18n } from "@/components/i18n-provider";
import { LOCALE_COOKIE, SUPPORTED_LOCALES, type Locale } from "@/lib/domain";
import { cn } from "@/lib/utils";

const NAMES: Record<Locale, string> = { ru: "Русский", en: "English" };

function rememberLocale(locale: Locale) {
  // Read by src/proxy.ts when a URL comes without a language prefix.
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
}

function Links({ className, onDark }: { className?: string; onDark?: boolean }) {
  const { locale } = useI18n();
  const pathname = usePathname();
  const rest = pathname.split("/").slice(2).join("/");

  return (
    <span className={cn("inline-flex items-center gap-1 text-sm", className)}>
      {SUPPORTED_LOCALES.map((code) => {
        const current = code === locale;
        return (
          <Link
            key={code}
            href={`/${code}${rest ? `/${rest}` : ""}`}
            hrefLang={code}
            lang={code}
            aria-current={current ? "true" : undefined}
            onClick={() => rememberLocale(code)}
            className={cn(
              "rounded-sm px-1.5 py-0.5 font-semibold",
              current
                ? onDark
                  ? "bg-paper/15 text-paper"
                  : "bg-wash-2 text-ink"
                : onDark
                  ? "text-paper/65 hover:text-paper"
                  : "text-ink-3 hover:text-ink",
            )}
          >
            {NAMES[code]}
          </Link>
        );
      })}
    </span>
  );
}

/** Links to the same page in each language. Reads the URL, so it brings its own Suspense boundary. */
export function LanguageSwitch(props: { className?: string; onDark?: boolean }) {
  return (
    <Suspense fallback={null}>
      <Links {...props} />
    </Suspense>
  );
}
