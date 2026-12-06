import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthPanel, AuthSkeleton } from "@/components/app/auth-panel";
import { getI18n } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("auth.signupTitle") };
}

export default function SignupPage({ searchParams }: PageProps<"/[lang]/signup">) {
  return (
    <Suspense fallback={<AuthSkeleton />}>
      <AuthPanel variant="signup" searchParams={searchParams} />
    </Suspense>
  );
}
