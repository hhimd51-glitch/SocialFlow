"use client";

import { Circle, CircleAlert, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/panel";
import { Segmented } from "@/components/ui/segmented";
import {
  YOUTUBE_PRIVACY,
  type InstagramFormat,
  type MediaKind,
  type ProviderId,
  type TargetOptions,
  type TikTokPrivacyLevel,
  type YouTubePrivacy,
} from "@/lib/domain";
import { translateDynamic } from "@/lib/i18n";
import { YOUTUBE_TITLE_MAX, type TikTokCreatorInfo, type ValidationIssue } from "@/lib/providers/rules";
import { cn } from "@/lib/utils";

export type Creator = { status: "loading" } | { status: "ready"; info: TikTokCreatorInfo } | { status: "error" };

type SettingsProps = {
  value: TargetOptions;
  onChange: (next: TargetOptions) => void;
};

/** Only the settings that belong to the network: nothing stale travels with a post. */
export function cleanOptions(provider: ProviderId, value: TargetOptions, commercial: boolean): TargetOptions {
  switch (provider) {
    case "tiktok":
      return {
        privacyLevel: value.privacyLevel,
        allowComment: value.allowComment === true,
        allowDuet: value.allowDuet === true,
        allowStitch: value.allowStitch === true,
        brandOrganic: commercial && value.brandOrganic === true,
        brandContent: commercial && value.brandContent === true,
        isAiGenerated: value.isAiGenerated === true,
      };
    case "instagram":
      return { format: value.format, shareToFeed: value.shareToFeed !== false };
    case "youtube":
      return {
        title: value.title?.trim() || undefined,
        privacy: value.privacy ?? "public",
        madeForKids: value.madeForKids === true,
        tags: value.tags,
      };
    case "telegram":
      return { silent: value.silent === true };
  }
}

const TIKTOK_MUSIC_URL = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
const TIKTOK_BRANDED_URL = "https://www.tiktok.com/legal/page/global/bc-policy/en";

/**
 * TikTok's posting settings. The shape of this form is prescribed by TikTok's
 * content sharing guidelines, which its app audit checks: the creator's name
 * is shown, visibility has no preselected value and offers only what the
 * creator's account allows, interactions start unchecked, commercial content
 * must be disclosed explicitly, and the consent line is always visible.
 */
function TikTokSettings({
  value,
  onChange,
  creator,
  commercial,
  onCommercial,
  onReload,
}: SettingsProps & {
  creator: Creator | undefined;
  commercial: boolean;
  onCommercial: (on: boolean) => void;
  onReload: () => void;
}) {
  const { t } = useI18n();

  if (!creator || creator.status === "loading") {
    return <p className="text-sm text-ink-3">{t("composer.tiktok.loading")}</p>;
  }
  if (creator.status === "error") {
    return (
      <Notice tone="bad" className="flex flex-wrap items-center justify-between gap-3">
        <span>{t("composer.tiktok.loadFailed")}</span>
        <Button size="sm" onClick={onReload}>
          {t("common.retry")}
        </Button>
      </Notice>
    );
  }

  const info = creator.info;
  const branded = commercial && value.brandContent === true;
  const interactions = [
    { key: "allowComment", label: t("composer.tiktok.comment"), disabled: info.commentDisabled },
    { key: "allowDuet", label: t("composer.tiktok.duet"), disabled: info.duetDisabled },
    { key: "allowStitch", label: t("composer.tiktok.stitch"), disabled: info.stitchDisabled },
  ] as const;

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">
        {t("composer.tiktok.postingAs", { name: info.nickname || `@${info.username}` })}
      </p>

      <Field label={t("composer.tiktok.privacy")} className="max-w-xs">
        {(id) => (
          <Select
            id={id}
            value={value.privacyLevel ?? ""}
            onChange={(event) =>
              onChange({ ...value, privacyLevel: (event.target.value || undefined) as TikTokPrivacyLevel | undefined })
            }
          >
            <option value="" disabled>
              {t("composer.tiktok.privacyPlaceholder")}
            </option>
            {info.privacyLevelOptions.map((level) => (
              // Branded content may not be private, so that choice goes away while it is ticked.
              <option key={level} value={level} disabled={branded && level === "SELF_ONLY"}>
                {t(`composer.tiktok.privacyOptions.${level}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>

      <fieldset>
        <legend className="text-sm font-semibold">{t("composer.tiktok.allow")}</legend>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
          {interactions.map((item) => (
            <Checkbox
              key={item.key}
              label={item.label}
              disabled={item.disabled}
              checked={!item.disabled && value[item.key] === true}
              onChange={(event) => onChange({ ...value, [item.key]: event.target.checked })}
            />
          ))}
        </div>
        {interactions.some((item) => item.disabled) ? (
          <p className="mt-1.5 text-sm text-ink-3">{t("composer.tiktok.disabledByAccount")}</p>
        ) : null}
      </fieldset>

      <div>
        <Checkbox
          label={t("composer.tiktok.commercial")}
          hint={t("composer.tiktok.commercialHint")}
          checked={commercial}
          onChange={(event) => onCommercial(event.target.checked)}
        />
        {commercial ? (
          <div className="mt-3 ml-[7px] space-y-3 border-l-2 border-line pl-[19px]">
            <Checkbox
              label={t("composer.tiktok.brandOrganic")}
              hint={t("composer.tiktok.brandOrganicHint")}
              checked={value.brandOrganic === true}
              onChange={(event) => onChange({ ...value, brandOrganic: event.target.checked })}
            />
            <Checkbox
              label={t("composer.tiktok.brandContent")}
              hint={t("composer.tiktok.brandContentHint")}
              checked={value.brandContent === true}
              disabled={value.privacyLevel === "SELF_ONLY"}
              onChange={(event) => onChange({ ...value, brandContent: event.target.checked })}
            />
          </div>
        ) : null}
      </div>

      <Checkbox
        label={t("composer.tiktok.aiGenerated")}
        checked={value.isAiGenerated === true}
        onChange={(event) => onChange({ ...value, isAiGenerated: event.target.checked })}
      />

      <p className="max-w-[68ch] text-sm text-ink-3">
        {t("composer.tiktok.consentMusic")}{" "}
        <a href={TIKTOK_MUSIC_URL} target="_blank" rel="noreferrer" className="text-ink-2 underline underline-offset-2">
          {t("composer.tiktok.consentMusicLink")}
        </a>
        {branded ? (
          <>
            {" "}
            {t("composer.tiktok.consentBranded")}{" "}
            <a
              href={TIKTOK_BRANDED_URL}
              target="_blank"
              rel="noreferrer"
              className="text-ink-2 underline underline-offset-2"
            >
              {t("composer.tiktok.consentBrandedLink")}
            </a>
          </>
        ) : null}
        . {t("composer.tiktok.processingNote")}
      </p>
    </div>
  );
}

function InstagramSettings({ value, onChange, mediaKind }: SettingsProps & { mediaKind: MediaKind | null }) {
  const { t } = useI18n();
  // Through the API every video is a reel and every photo a feed post; a story can be either.
  const formats: InstagramFormat[] =
    mediaKind === "video" ? ["reel", "story"] : mediaKind === "image" ? ["post", "story"] : ["reel", "post", "story"];

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p className="text-sm font-semibold">{t("composer.instagram.format")}</p>
        <Segmented
          label={t("composer.instagram.format")}
          value={value.format}
          onChange={(format) => onChange({ ...value, format })}
          options={formats.map((format) => ({ value: format, label: t(`composer.instagram.formats.${format}`) }))}
        />
      </div>
      {value.format === "reel" ? (
        <Checkbox
          label={t("composer.instagram.shareToFeed")}
          checked={value.shareToFeed !== false}
          onChange={(event) => onChange({ ...value, shareToFeed: event.target.checked })}
        />
      ) : null}
      {value.format === "story" ? <p className="text-sm text-ink-3">{t("composer.instagram.storyNote")}</p> : null}
    </div>
  );
}

function YouTubeSettings({ value, onChange }: SettingsProps) {
  const { t } = useI18n();
  // The field keeps what was typed (a trailing comma, say); the option holds the parsed list.
  const [tagsText, setTagsText] = useState(() => value.tags?.join(", ") ?? "");
  const title = value.title ?? "";

  return (
    <div className="space-y-4">
      <Field label={t("composer.youtube.title")} aside={title ? `${title.length} / ${YOUTUBE_TITLE_MAX}` : undefined}>
        {(id) => (
          <Input
            id={id}
            value={title}
            placeholder={t("composer.youtube.titlePlaceholder")}
            onChange={(event) => onChange({ ...value, title: event.target.value })}
          />
        )}
      </Field>
      <Field label={t("composer.youtube.privacy")} className="max-w-xs">
        {(id) => (
          <Select
            id={id}
            value={value.privacy ?? "public"}
            onChange={(event) => onChange({ ...value, privacy: event.target.value as YouTubePrivacy })}
          >
            {YOUTUBE_PRIVACY.map((privacy) => (
              <option key={privacy} value={privacy}>
                {t(`composer.youtube.privacyOptions.${privacy}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Checkbox
        label={t("composer.youtube.madeForKids")}
        hint={t("composer.youtube.madeForKidsHint")}
        checked={value.madeForKids === true}
        onChange={(event) => onChange({ ...value, madeForKids: event.target.checked })}
      />
      <Field label={t("composer.youtube.tags")} aside={t("common.optional")}>
        {(id) => (
          <Input
            id={id}
            value={tagsText}
            placeholder={t("composer.youtube.tagsPlaceholder")}
            onChange={(event) => {
              setTagsText(event.target.value);
              const tags = event.target.value
                .split(",")
                .map((tag) => tag.trim())
                .filter(Boolean);
              onChange({ ...value, tags: tags.length ? tags : undefined });
            }}
          />
        )}
      </Field>
    </div>
  );
}

function TelegramSettings({ value, onChange }: SettingsProps) {
  const { t } = useI18n();
  return (
    <Checkbox
      label={t("composer.telegram.silent")}
      checked={value.silent === true}
      onChange={(event) => onChange({ ...value, silent: event.target.checked })}
    />
  );
}

export function NetworkSettings({
  provider,
  mediaKind,
  creator,
  commercial,
  onCommercial,
  onReloadCreator,
  ...settings
}: SettingsProps & {
  provider: ProviderId;
  mediaKind: MediaKind | null;
  creator: Creator | undefined;
  commercial: boolean;
  onCommercial: (on: boolean) => void;
  onReloadCreator: () => void;
}) {
  switch (provider) {
    case "tiktok":
      return (
        <TikTokSettings
          {...settings}
          creator={creator}
          commercial={commercial}
          onCommercial={onCommercial}
          onReload={onReloadCreator}
        />
      );
    case "instagram":
      return <InstagramSettings {...settings} mediaKind={mediaKind} />;
    case "youtube":
      return <YouTubeSettings {...settings} />;
    case "telegram":
      return <TelegramSettings {...settings} />;
  }
}

/**
 * What a network still needs from this post. Before the first attempt to
 * publish these read as a to-do list; after it, unmet requirements turn red.
 */
export function IssueList({ issues, attempted }: { issues: ValidationIssue[]; attempted: boolean }) {
  const { t } = useI18n();
  if (issues.length === 0) return null;
  return (
    <ul className="space-y-1">
      {issues.map((issue) => {
        const warning = issue.level === "warning";
        const Icon = warning ? TriangleAlert : attempted ? CircleAlert : Circle;
        return (
          <li
            key={issue.code}
            className={cn(
              "flex items-start gap-2 text-sm",
              warning ? "text-signal-ink" : attempted ? "text-bad" : "text-ink-2",
            )}
          >
            <Icon className="mt-[3px] size-3.5 shrink-0" aria-hidden />
            <span>{translateDynamic(t, `issues.${issue.code}`, issue.params) ?? issue.code}</span>
          </li>
        );
      })}
    </ul>
  );
}
