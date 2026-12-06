import Link from "next/link";
import { LanguageSwitch } from "@/components/app/language-switch";
import { Wordmark } from "@/components/app/wordmark";
import { getLocale } from "@/lib/i18n/server";

export default async function AuthLayout({ children }: LayoutProps<"/[lang]">) {
  const locale = await getLocale();
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-sm flex-col px-4 py-10">
      <Link href={`/${locale}`} className="self-start">
        <Wordmark />
      </Link>
      <main className="my-auto py-10">{children}</main>
      <LanguageSwitch className="self-start" />
    </div>
  );
}
