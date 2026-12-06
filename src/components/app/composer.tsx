"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { toast } from "sonner";
import { MediaField } from "@/components/app/composer-media";
import { cleanOptions, IssueList, NetworkSettings, type Creator } from "@/components/app/composer-networks";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/field";
import { LineBullet } from "@/components/ui/line-bullet";
import { Notice, Panel, PanelHeader } from "@/components/ui/panel";
import { Segmented } from "@/components/ui/segmented";
import { savePostAction, tiktokCreatorInfoAction } from "@/lib/actions/posts";
import type { AccountStatus, ProviderId, TargetOptions } from "@/lib/domain";
import { translateDynamic } from "@/lib/i18n";
import { defaultOptions, hasErrors, validateTarget, type MediaFacts, type ValidationIssue } from "@/lib/providers/rules";
import type { MediaView } from "@/lib/services/media";
import { fromDateTimeLocalValue } from "@/lib/time";
import { cn } from "@/lib/utils";

export type ComposerAccount = {
  id: string;
  provider: ProviderId;
  name: string;
  status: AccountStatus;
  /** The account's next free queue slot, already formatted ("Сегодня, 19:00"), or null when it has none. */
  nextSlot: string | null;
};

export type When = "queue" | "at" | "now";

export type ComposerInitial = {
  /** Present when editing an existing post. */
  postId?: string;
  caption: string;
  media: MediaView | null;
  targets: { accountId: string; captionOverride: string | null; options: TargetOptions }[];
  when: When;
  /** Value for the date-and-time field, in the workspace time zone. */
  at: string;
  /** The earliest value that field accepts. */
  minAt: string;
  /** TikTok's current settings for the TikTok accounts the post already goes to, fetched by the server. */
  creators?: Record<string, Creator>;
};

type Props = {
  slug: string;
  timezone: string;
  accounts: ComposerAccount[];
  hasSlots: boolean;
  initial: ComposerInitial;
};

function ComposerForm({ slug, timezone, accounts, hasSlots, initial }: Props) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const base = `/${locale}/w/${slug}`;

  const known = new Set(accounts.map((account) => account.id));
  const initialTargets = initial.targets.filter((target) => known.has(target.accountId));

  const [selected, setSelected] = useState(() => initialTargets.map((target) => target.accountId));
  const [media, setMedia] = useState(initial.media);
  const [caption, setCaption] = useState(initial.caption);
  const [options, setOptions] = useState<Record<string, TargetOptions>>(() =>
    Object.fromEntries(initialTargets.map((target) => [target.accountId, target.options])),
  );
  /** Accounts with a caption of their own; an entry exists only while the box is ticked. */
  const [ownCaptions, setOwnCaptions] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      initialTargets.filter((target) => target.captionOverride).map((target) => [target.accountId, target.captionOverride!]),
    ),
  );
  /** TikTok: whether "disclose commercial content" is switched on, per account. */
  const [commercial, setCommercial] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      initialTargets.map((target) => [target.accountId, Boolean(target.options.brandOrganic || target.options.brandContent)]),
    ),
  );
  const [creators, setCreators] = useState<Record<string, Creator>>(initial.creators ?? {});
  const [when, setWhen] = useState<When>(initial.when);
  const [at, setAt] = useState(initial.at);
  const [attempted, setAttempted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [serverIssues, setServerIssues] = useState<Record<string, ValidationIssue[]>>({});
  const [pending, startTransition] = useTransition();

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
  const mediaFacts: MediaFacts[] = media
    ? [
        {
          kind: media.kind,
          mime: media.mime,
          sizeBytes: media.sizeBytes,
          durationMs: media.durationMs,
          width: media.width,
          height: media.height,
        },
      ]
    : [];

  /* The same checks the server runs before scheduling, live. */
  const issues: Record<string, ValidationIssue[]> = {};
  for (const account of chosen) {
    const value = options[account.id] ?? {};
    const creator = creators[account.id];
    const own = ownCaptions[account.id];
    const found = validateTarget({
      provider: account.provider,
      caption: own?.trim() ? own : caption,
      options: value,
      media: mediaFacts,
      creatorInfo: creator?.status === "ready" ? creator.info : null,
    });
    if (account.provider === "tiktok" && commercial[account.id] && !value.brandOrganic && !value.brandContent) {
      found.push({ level: "error", code: "brand_choice_required" });
    }
    for (const extra of serverIssues[account.id] ?? []) {
      if (!found.some((issue) => issue.code === extra.code)) found.push(extra);
    }
    issues[account.id] = found;
  }
  const blocked = Object.values(issues).some(hasErrors);

  function toggleAccount(account: ComposerAccount) {
    if (selected.includes(account.id)) {
      setSelected(selected.filter((id) => id !== account.id));
      return;
    }
    setSelected([...selected, account.id]);
    if (!options[account.id]) {
      setOptions((current) => ({ ...current, [account.id]: defaultOptions(account.provider, mediaFacts) }));
    }
    if (account.provider === "tiktok" && !creators[account.id]) {
      setCreators((current) => ({ ...current, [account.id]: { status: "loading" } }));
      void loadCreator(account.id);
    }
  }

  function changeMedia(next: MediaView | null) {
    setMedia(next);
    if (!next) return;
    // Instagram: a video can only be a reel or a story, a photo only a post or a story.
    setOptions((current) => {
      const updated = { ...current };
      for (const account of accounts) {
        const value = updated[account.id];
        if (account.provider !== "instagram" || !value) continue;
        if (next.kind === "image" && value.format === "reel") updated[account.id] = { ...value, format: "post" };
        if (next.kind === "video" && value.format === "post") updated[account.id] = { ...value, format: "reel" };
      }
      return updated;
    });
  }

  function submit(intent: "draft" | "publish") {
    setFormError(null);
    setServerIssues({});

    let schedule: { mode: "draft" | "now" | "queue" } | { mode: "at"; at: string } = { mode: "draft" };
    if (intent === "publish") {
      setAttempted(true);
      if (chosen.length === 0) return setFormError(t("composer.errors.no_targets"));
      if (blocked) return setFormError(t("composer.errors.invalid"));
      if (when === "at") {
        const instant = fromDateTimeLocalValue(at, timezone);
        if (!instant) return setFormError(t("composer.errors.time_required"));
        schedule = { mode: "at", at: instant.toISOString() };
      } else {
        schedule = { mode: when };
      }
    }

    startTransition(async () => {
      const result = await savePostAction(slug, {
        postId: initial.postId,
        caption,
        mediaIds: media ? [media.id] : [],
        targets: chosen.map((account) => ({
          accountId: account.id,
          captionOverride: ownCaptions[account.id]?.trim() ? ownCaptions[account.id] : null,
          options: cleanOptions(account.provider, options[account.id] ?? {}, commercial[account.id] === true),
        })),
        schedule,
      });

      if (result.ok) {
        toast.success(
          t(intent === "draft" ? "composer.doneDraft" : when === "now" ? "composer.doneNow" : "composer.doneScheduled"),
        );
        router.push(`${base}/posts/${result.postId}`);
        return;
      }
      if ("issues" in result && result.issues) setServerIssues(result.issues);
      setFormError(
        translateDynamic(t, `composer.errors.${result.error}`) ??
          (result.error === "forbidden" ? t("common.forbidden") : t("common.error")),
      );
    });
  }

  return (
    <form
      className="max-w-3xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit("publish");
      }}
    >
      <Panel>
        <PanelHeader title={t("composer.accounts")} />
        <div className="px-4 py-3.5">
          {accounts.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-ink-2">{t("composer.accountsEmpty")}</p>
              <Link href={`${base}/accounts`} className="font-semibold underline underline-offset-2">
                {t("composer.accountsLink")}
              </Link>
            </div>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {accounts.map((account) => {
                const on = selected.includes(account.id);
                const unusable = account.status !== "active";
                return (
                  <li key={account.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      disabled={unusable && !on}
                      onClick={() => toggleAccount(account)}
                      className={cn(
                        "flex h-10 items-center gap-2 rounded-md border pr-3 pl-2 text-left font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55",
                        on ? "border-ink bg-ink text-paper" : "border-line-strong bg-paper hover:bg-wash",
                      )}
                    >
                      <LineBullet provider={account.provider} className={on ? "ring-1 ring-paper/40" : undefined} />
                      <span className="max-w-48 truncate">{account.name}</span>
                      {unusable ? (
                        <span className={cn("text-sm font-normal", on ? "text-paper/75" : "text-bad")}>
                          {t("composer.accountNeedsReauth")}
                        </span>
                      ) : null}
                      {on ? <Check className="size-4 shrink-0" strokeWidth={2.5} aria-hidden /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Panel>

      <Panel>
        <PanelHeader title={t("composer.media")} />
        <div className="px-4 py-3.5">
          <MediaField slug={slug} media={media} onChange={changeMedia} />
        </div>
      </Panel>

      <Panel>
        <div className="px-4 py-3.5">
          <Field label={t("composer.caption")} aside={caption.length > 0 ? caption.length : undefined}>
            {(id) => (
              <Textarea
                id={id}
                value={caption}
                placeholder={t("composer.captionPlaceholder")}
                onChange={(event) => setCaption(event.target.value)}
              />
            )}
          </Field>
        </div>
      </Panel>

      {chosen.map((account) => {
        const network = t(`providers.${account.provider}`);
        const own = ownCaptions[account.id];
        return (
          <Panel key={account.id}>
            <PanelHeader
              title={
                <span className="flex items-center gap-2">
                  <LineBullet provider={account.provider} />
                  <span className="truncate">{account.name}</span>
                </span>
              }
            />
            <div className="space-y-4 px-4 py-3.5">
              <NetworkSettings
                provider={account.provider}
                value={options[account.id] ?? {}}
                onChange={(next) => setOptions((current) => ({ ...current, [account.id]: next }))}
                mediaKind={media?.kind ?? null}
                creator={creators[account.id]}
                commercial={commercial[account.id] === true}
                onCommercial={(on) => setCommercial((current) => ({ ...current, [account.id]: on }))}
                onReloadCreator={() => {
                  setCreators((current) => ({ ...current, [account.id]: { status: "loading" } }));
                  void loadCreator(account.id);
                }}
              />

              <div>
                <Checkbox
                  label={t("composer.ownCaption", { network })}
                  checked={own !== undefined}
                  onChange={(event) =>
                    setOwnCaptions((current) => {
                      const { [account.id]: _dropped, ...rest } = current;
                      void _dropped;
                      // Start from the shared caption: it is usually an edit, not a rewrite.
                      return event.target.checked ? { ...rest, [account.id]: caption } : rest;
                    })
                  }
                />
                {own !== undefined ? (
                  <Textarea
                    aria-label={t("composer.ownCaption", { network })}
                    className="mt-2 min-h-24"
                    value={own}
                    onChange={(event) => setOwnCaptions((current) => ({ ...current, [account.id]: event.target.value }))}
                  />
                ) : null}
              </div>

              <IssueList issues={issues[account.id] ?? []} attempted={attempted} />
            </div>
          </Panel>
        );
      })}

      <Panel>
        <PanelHeader title={t("composer.when")} />
        <div className="space-y-3 px-4 py-3.5">
          <Segmented
            label={t("composer.when")}
            value={when}
            onChange={setWhen}
            options={[
              { value: "queue", label: t("composer.whenQueue"), disabled: !hasSlots },
              { value: "at", label: t("composer.whenAt") },
              { value: "now", label: t("composer.whenNow") },
            ]}
            className="max-sm:flex max-sm:flex-col"
          />

          {!hasSlots ? (
            <p className="text-sm text-ink-3">
              {t("composer.whenQueueNoSlots")}{" "}
              <Link href={`${base}/queue`} className="font-semibold text-ink-2 underline underline-offset-2">
                {t("composer.whenQueueSetup")}
              </Link>
            </p>
          ) : null}

          {when === "queue" ? (
            <div>
              <p className="text-sm text-ink-3">{t("composer.whenQueueHint")}</p>
              {chosen.length > 0 ? (
                <ul className="mt-2 space-y-1">
                  {chosen.map((account) => (
                    <li key={account.id} className="flex items-center gap-2">
                      <LineBullet provider={account.provider} size="sm" />
                      <span className="numerals text-[1.125rem] font-semibold">{account.nextSlot ?? "—"}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {when === "at" ? (
            <Field
              label={t("composer.whenAt")}
              hint={t("common.timezone", { tz: timezone.replaceAll("_", " ") })}
              className="max-w-xs"
            >
              {(id) => (
                <Input
                  id={id}
                  type="datetime-local"
                  value={at}
                  min={initial.minAt}
                  onChange={(event) => setAt(event.target.value)}
                />
              )}
            </Field>
          ) : null}

          {when === "now" ? <p className="text-sm text-ink-3">{t("composer.whenNowHint")}</p> : null}
        </div>
      </Panel>

      {formError ? <Notice tone="bad">{formError}</Notice> : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? t("composer.saving") : when === "now" ? t("composer.submitNow") : t("composer.submitSchedule")}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => submit("draft")}>
          {t("composer.submitDraft")}
        </Button>
      </div>
    </form>
  );
}

/**
 * The post editor. Keyed on the router's `bfcacheId`: arriving by a link
 * starts a fresh post, while going back in history brings the draft back
 * exactly as it was left.
 */
export function Composer(props: Props) {
  const { bfcacheId } = useRouter();
  return <ComposerForm key={bfcacheId} {...props} />;
}
