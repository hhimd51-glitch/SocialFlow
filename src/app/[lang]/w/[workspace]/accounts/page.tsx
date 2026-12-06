import type { Metadata } from "next";
import { Suspense } from "react";
import { DisconnectButton, SandboxButtons, TelegramConnectButton } from "@/components/app/account-controls";
import { FlashToast } from "@/components/app/flash-toast";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { buttonStyles } from "@/components/ui/button";
import { LineBullet } from "@/components/ui/line-bullet";
import { EmptyState, PageHeader, Panel, PanelHeader } from "@/components/ui/panel";
import { StatusPill, type Tone } from "@/components/ui/status-pill";
import { openWorkspace } from "@/lib/auth/page";
import type { SocialAccount } from "@/lib/db/schema";
import { PROVIDERS, type AccountStatus, type ProviderId } from "@/lib/domain";
import { isSandboxEnabled } from "@/lib/env";
import { translateDynamic } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { getProvider } from "@/lib/providers";
import { listAccounts } from "@/lib/services/accounts";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("nav.accounts") };
}

const STATUS_TONE: Record<AccountStatus, Tone> = { active: "ok", needs_reauth: "bad", disabled: "off" };

/** The environment variables that hold each network's app keys, for the "not set up" hint. */
const KEY_VARS: Record<Exclude<ProviderId, "telegram">, string> = {
  tiktok: "TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET",
  instagram: "INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET",
  youtube: "GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET",
};

async function Accounts({ params, searchParams }: Pick<PageProps<"/[lang]/w/[workspace]/accounts">, "params" | "searchParams">) {
  const [{ db, workspace, slug, locale, t, canAdmin }, query] = await Promise.all([openWorkspace(params), searchParams]);
  const accounts = await listAccounts(db, workspace.id);
  const connected = accounts.filter((account) => account.status !== "disabled");
  const disconnected = accounts.filter((account) => account.status === "disabled");

  const startUrl = (provider: ProviderId) =>
    `/api/oauth/${provider}/start?workspace=${encodeURIComponent(slug)}&locale=${locale}`;

  /** The way to connect (or reconnect) an account of this network, or why it is not possible. */
  const connectControl = (provider: ProviderId, label: string, size: "sm" | "md" = "md") => {
    if (provider === "telegram") return <TelegramConnectButton slug={slug} label={label} />;
    const { connect } = getProvider(provider);
    if (connect.kind === "oauth" && connect.isConfigured()) {
      // A plain link, not <Link>: this leaves the app for the network's consent screen.
      return (
        <a href={startUrl(provider)} className={buttonStyles({ variant: "secondary", size })}>
          {label}
        </a>
      );
    }
    return null;
  };

  const flash =
    typeof query.connected === "string"
      ? { tone: "ok" as const, message: t("accounts.connectedToast", { name: query.connected }) }
      : typeof query.error === "string"
        ? {
            tone: "bad" as const,
            message:
              translateDynamic(t, `accounts.errors.${query.error}`, {
                message: typeof query.message === "string" ? query.message : "",
              }) ?? t("common.error"),
          }
        : null;

  const row = (account: SocialAccount) => (
    <li key={account.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <LineBullet provider={account.provider} muted={account.status === "disabled"} />
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="truncate font-semibold">{account.displayName}</span>
          {account.username ? <span className="text-sm text-ink-3">@{account.username}</span> : null}
          {account.sandbox ? (
            <span className="rounded-xs border border-line-strong px-1 text-xs font-semibold text-ink-3">
              {t("common.demo")}
            </span>
          ) : null}
        </p>
        {account.status === "needs_reauth" && account.lastError ? (
          <p className="mt-0.5 text-sm text-bad">{account.lastError}</p>
        ) : null}
      </div>
      {/* On a phone the status and the actions take a line of their own, under the name. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-sm:w-full max-sm:pl-10">
        <StatusPill tone={STATUS_TONE[account.status]}>{t(`status.account.${account.status}`)}</StatusPill>
        {canAdmin && !account.sandbox && account.status !== "active"
          ? connectControl(account.provider, t("common.reconnect"), "sm")
          : null}
        {canAdmin && account.status !== "disabled" ? (
          <DisconnectButton slug={slug} accountId={account.id} name={account.displayName} />
        ) : null}
      </div>
    </li>
  );

  return (
    <>
      {flash ? <FlashToast {...flash} /> : null}
      <PageHeader title={t("accounts.title")} lead={t("accounts.intro")} />

      <div className="space-y-4">
        <Panel>
          <PanelHeader title={t("accounts.connected")} />
          {connected.length === 0 ? (
            <EmptyState title={t("accounts.empty")} />
          ) : (
            <ul className="divide-y divide-line">{connected.map(row)}</ul>
          )}
        </Panel>

        {canAdmin ? (
          <Panel>
            <PanelHeader title={t("accounts.addTitle")} />
            <ul className="divide-y divide-line">
              {PROVIDERS.map((provider) => {
                const network = t(`providers.${provider}`);
                const control = connectControl(provider, t("accounts.connect", { network }));
                return (
                  <li key={provider} className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-3.5">
                    <LineBullet provider={provider} size="lg" className="mt-0.5" />
                    <div className="min-w-0 flex-1 basis-64">
                      <p className="font-semibold">{network}</p>
                      <p className="mt-0.5 max-w-[68ch] text-sm text-ink-2">{t(`accounts.notes.${provider}`)}</p>
                      {control === null && provider !== "telegram" ? (
                        <p className="mt-1.5 max-w-[68ch] text-sm text-signal-ink">
                          {t("accounts.notConfigured", { vars: KEY_VARS[provider] })}
                        </p>
                      ) : null}
                    </div>
                    {control}
                  </li>
                );
              })}
              {isSandboxEnabled() ? (
                <li className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-b-lg bg-wash px-4 py-3.5">
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="font-semibold">{t("accounts.sandbox")}</p>
                    <p className="mt-0.5 max-w-[68ch] text-sm text-ink-2">{t("accounts.sandboxHint")}</p>
                  </div>
                  <SandboxButtons slug={slug} />
                </li>
              ) : null}
            </ul>
          </Panel>
        ) : null}

        {disconnected.length > 0 ? (
          <Panel>
            <PanelHeader title={t("accounts.disconnectedTitle")} />
            <ul className="divide-y divide-line">{disconnected.map(row)}</ul>
          </Panel>
        ) : null}
      </div>
    </>
  );
}

export default function AccountsPage({ params, searchParams }: PageProps<"/[lang]/w/[workspace]/accounts">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Accounts params={params} searchParams={searchParams} />
    </Suspense>
  );
}
