"use client";

import { Check, RefreshCw } from "lucide-react";
import { useCallback, useState, useTransition } from "react";
import { toast } from "sonner";
import { cleanOptions, IssueList, NetworkSettings, type Creator } from "@/components/app/composer-networks";
import { ConfirmButton } from "@/components/app/confirm-button";
import { useActionError } from "@/components/app/use-action-error";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { LineBullet } from "@/components/ui/line-bullet";
import { Notice, Panel, PanelHeader } from "@/components/ui/panel";
import { Segmented } from "@/components/ui/segmented";
import { tiktokCreatorInfoAction } from "@/lib/actions/posts";
import { deleteSourceAction, syncSourceAction, updateSourceAction } from "@/lib/actions/sources";
import type { ProviderId, SourceMode, TargetOptions } from "@/lib/domain";
import { defaultOptions, validateTarget, type ValidationIssue } from "@/lib/providers/rules";
import { cn } from "@/lib/utils";

export type SourceView = {
  id: string;
  accountLabel: string;
  folderId: string;
  folderName: string;
  accountIds: string[];
  accountOptions: Record<string, TargetOptions>;
  mode: SourceMode;
  captionTemplate: string;
  enabled: boolean;
  /** Already formatted for display, or null when the folder has never been checked. */
  lastSynced: string | null;
  lastError: string | null;
  importedCount: number;
  /** TikTok's current settings for the TikTok accounts already chosen, fetched by the server. */
  creators: Record<string, Creator>;
};

export type SourceAccount = { id: string; provider: ProviderId; name: string; active: boolean };

/** Settings that an imported post cannot be scheduled without; the rest depends on each file. */
const SETTING_ISSUES: ValidationIssue["code"][] = [
  "privacy_required",
  "privacy_not_allowed",
  "branded_not_private",
  "brand_choice_required",
];

export function SourceCard({
  slug,
  source,
  accounts,
  canAdmin,
  canEdit,
}: {
  slug: string;
  source: SourceView;
  accounts: SourceAccount[];
  canAdmin: boolean;
  canEdit: boolean;
}) {
  const { t } = useI18n();
  const errorText = useActionError("sources.errors");

  const [folder, setFolder] = useState("");
  const [selected, setSelected] = useState(() => source.accountIds.filter((id) => accounts.some((a) => a.id === id)));
  const [options, setOptions] = useState<Record<string, TargetOptions>>(source.accountOptions);
  const [commercial, setCommercial] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      Object.entries(source.accountOptions).map(([id, value]) => [id, Boolean(value.brandOrganic || value.brandContent)]),
    ),
  );
  const [creators, setCreators] = useState<Record<string, Creator>>(source.creators);
  const [mode, setMode] = useState<SourceMode>(source.mode);
  const [template, setTemplate] = useState(source.captionTemplate);
  const [enabled, setEnabled] = useState(source.enabled);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const [syncing, startSyncing] = useTransition();

  const loadCreator = useCallback(
    async (accountId: string) => {
      const result = await tiktokCreatorInfoAction(slug, accountId);
      setCreators((current) => ({
        ...current,
        [accountId]: result.ok ? { status: "ready", info: result.info } : { status: "error" },
      }));
    },
    [slug],
  );

  const chosen = accounts.filter((account) => selected.includes(account.id));

  function toggle(account: SourceAccount) {
    if (selected.includes(account.id)) {
      setSelected(selected.filter((id) => id !== account.id));
      return;
    }
    setSelected([...selected, account.id]);
    if (!options[account.id]) {
      setOptions((current) => ({ ...current, [account.id]: defaultOptions(account.provider, []) }));
    }
    if (account.provider === "tiktok" && !creators[account.id]) {
      setCreators((current) => ({ ...current, [account.id]: { status: "loading" } }));
      void loadCreator(account.id);
    }
  }

  function settingIssues(account: SourceAccount): ValidationIssue[] {
    const value = options[account.id] ?? {};
    const creator = creators[account.id];
    // A stand-in file: only the checks on the settings themselves are of interest here.
    const found = validateTarget({
      provider: account.provider,
      caption: "-",
      options: value,
      media: [{ kind: "video", mime: "video/mp4", sizeBytes: 1, durationMs: 10_000 }],
      creatorInfo: creator?.status === "ready" ? creator.info : null,
    }).filter((issue) => SETTING_ISSUES.includes(issue.code));
    if (account.provider === "tiktok" && commercial[account.id] && !value.brandOrganic && !value.brandContent) {
      found.push({ level: "error", code: "brand_choice_required" });
    }
    return found;
  }

  function save() {
    setError(null);
    startSaving(async () => {
      const result = await updateSourceAction(slug, source.id, {
        folder,
        accountIds: selected,
        accountOptions: Object.fromEntries(
          chosen.map((account) => [
            account.id,
            cleanOptions(account.provider, options[account.id] ?? {}, commercial[account.id] === true),
          ]),
        ),
        mode,
        captionTemplate: template,
        enabled,
      });
      if (result.ok) {
        setFolder("");
        toast.success(t("common.saved"));
      } else {
        setError(errorText(result));
      }
    });
  }

  function sync() {
    startSyncing(async () => {
      const result = await syncSourceAction(slug, source.id);
      if (!result.ok) {
        toast.error(errorText(result), { duration: 8000 });
        return;
      }
      const { imported, remaining } = result.report;
      toast.success(imported > 0 ? t("sources.synced", { count: imported }) : t("sources.syncedNothing"), {
        description: remaining > 0 ? t("sources.remaining", { count: remaining }) : undefined,
      });
    });
  }

  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span>Google Drive</span>
            <span className="text-sm font-normal text-ink-3">{source.accountLabel}</span>
          </span>
        }
        aside={
          canEdit && source.folderId ? (
            <Button size="sm" disabled={syncing} onClick={sync}>
              <RefreshCw className={cn(syncing && "animate-spin")} aria-hidden />
              {syncing ? t("sources.syncing") : t("sources.syncNow")}
            </Button>
          ) : null
        }
      />

      <div className="space-y-5 px-4 py-4">
        <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-3">
          <div>
            <dt className="sr-only">{t("sources.folder")}</dt>
            <dd className={cn("font-semibold", !source.folderId && "text-signal-ink")}>
              {source.folderId ? t("sources.folderCurrent", { name: source.folderName }) : t("sources.folderMissing")}
            </dd>
          </div>
          <div className="text-ink-2">{t("sources.lastSync", { time: source.lastSynced ?? t("sources.never") })}</div>
          <div className="text-ink-2">{t("sources.imported", { count: source.importedCount })}</div>
        </dl>

        {source.lastError ? (
          <Notice tone="bad">{t("sources.errors.sync_failed", { message: source.lastError })}</Notice>
        ) : null}

        {canAdmin ? (
          <form
            className="space-y-5 border-t border-line pt-5"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Field
              label={t("sources.folder")}
              hint={source.folderId ? t("sources.folderCurrent", { name: source.folderName }) : undefined}
              className="max-w-xl"
            >
              {(id) => (
                <Input
                  id={id}
                  value={folder}
                  placeholder={t("sources.folderPlaceholder")}
                  required={!source.folderId}
                  onChange={(event) => setFolder(event.target.value)}
                />
              )}
            </Field>

            <fieldset>
              <legend className="text-sm font-semibold">{t("sources.targets")}</legend>
              {accounts.length === 0 ? (
                <p className="mt-1.5 text-ink-3">{t("sources.targetsEmpty")}</p>
              ) : (
                <ul className="mt-1.5 flex flex-wrap gap-2">
                  {accounts.map((account) => {
                    const on = selected.includes(account.id);
                    return (
                      <li key={account.id}>
                        <button
                          type="button"
                          aria-pressed={on}
                          disabled={!account.active && !on}
                          onClick={() => toggle(account)}
                          className={cn(
                            "flex h-10 items-center gap-2 rounded-md border pr-3 pl-2 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55",
                            on ? "border-ink bg-ink text-paper" : "border-line-strong bg-paper hover:bg-wash",
                          )}
                        >
                          <LineBullet provider={account.provider} className={on ? "ring-1 ring-paper/40" : undefined} />
                          <span className="max-w-48 truncate">{account.name}</span>
                          {on ? <Check className="size-4 shrink-0" strokeWidth={2.5} aria-hidden /> : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </fieldset>

            {chosen
              .filter((account) => account.provider !== "instagram")
              .map((account) => (
                <fieldset key={account.id} className="rounded-md border border-line px-4 pt-2 pb-4">
                  <legend className="-ml-1 flex items-center gap-2 px-1 font-semibold">
                    <LineBullet provider={account.provider} size="sm" />
                    {t("composer.settings", { network: account.name })}
                  </legend>
                  <div className="space-y-4 pt-1">
                    <NetworkSettings
                      provider={account.provider}
                      value={options[account.id] ?? {}}
                      onChange={(next) => setOptions((current) => ({ ...current, [account.id]: next }))}
                      mediaKind={null}
                      creator={creators[account.id]}
                      commercial={commercial[account.id] === true}
                      onCommercial={(on) => setCommercial((current) => ({ ...current, [account.id]: on }))}
                      onReloadCreator={() => {
                        setCreators((current) => ({ ...current, [account.id]: { status: "loading" } }));
                        void loadCreator(account.id);
                      }}
                    />
                    <IssueList issues={settingIssues(account)} attempted={false} />
                  </div>
                </fieldset>
              ))}

            <div className="space-y-1.5">
              <p className="text-sm font-semibold">{t("sources.mode")}</p>
              <Segmented
                label={t("sources.mode")}
                value={mode}
                onChange={setMode}
                options={[
                  { value: "queue", label: t("sources.modeQueue") },
                  { value: "draft", label: t("sources.modeDraft") },
                ]}
              />
              <p className="max-w-[68ch] text-sm text-ink-3">
                {mode === "queue" ? t("sources.modeQueueHint") : t("sources.modeDraftHint")}
              </p>
            </div>

            <Field label={t("sources.template")} hint={t("sources.templateHint")} className="max-w-xl">
              {(id) => <Input id={id} value={template} onChange={(event) => setTemplate(event.target.value)} />}
            </Field>

            <Checkbox
              label={t("sources.enabled")}
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />

            {error ? <Notice tone="bad">{error}</Notice> : null}

            <div className="flex flex-wrap justify-between gap-2">
              <Button type="submit" variant="primary" disabled={saving}>
                {t("common.save")}
              </Button>
              <ConfirmButton
                variant="ghost"
                title={t("sources.remove")}
                text={t("sources.removeConfirm")}
                confirmLabel={t("sources.remove")}
                onConfirm={async () => {
                  const result = await deleteSourceAction(slug, source.id);
                  if (result.ok) toast.success(t("sources.removed"));
                  else toast.error(errorText(result));
                  return result.ok;
                }}
              >
                {t("sources.remove")}
              </ConfirmButton>
            </div>
          </form>
        ) : null}
      </div>
    </Panel>
  );
}
