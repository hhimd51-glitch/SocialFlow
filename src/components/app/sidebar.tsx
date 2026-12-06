"use client";

import {
  AtSign,
  CalendarDays,
  ChartColumn,
  Check,
  ChevronsUpDown,
  FolderInput,
  Images,
  Inbox,
  LayoutDashboard,
  ListOrdered,
  LogOut,
  Menu as MenuIcon,
  Plus,
  Rows3,
  Settings,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Dialog } from "radix-ui";
import { useState, useTransition } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Wordmark } from "@/components/app/wordmark";
import { buttonStyles } from "@/components/ui/button";
import { Menu, MenuItem, MenuLabel, MenuLink, MenuSeparator } from "@/components/ui/menu";
import { signOut } from "@/lib/actions/auth";
import { LOCALE_COOKIE, SUPPORTED_LOCALES, type Locale } from "@/lib/domain";
import type { MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type SidebarProps = {
  slug: string;
  workspaceName: string;
  workspaces: { slug: string; name: string }[];
  user: { name: string | null; email: string };
  canEdit: boolean;
  inboxCount: number;
};

const NAV: { segment: string; label: MessageKey; icon: LucideIcon }[] = [
  { segment: "", label: "nav.overview", icon: LayoutDashboard },
  { segment: "calendar", label: "nav.calendar", icon: CalendarDays },
  { segment: "posts", label: "nav.posts", icon: Rows3 },
  { segment: "queue", label: "nav.queue", icon: ListOrdered },
  { segment: "media", label: "nav.media", icon: Images },
  { segment: "accounts", label: "nav.accounts", icon: AtSign },
  { segment: "sources", label: "nav.sources", icon: FolderInput },
  { segment: "analytics", label: "nav.analytics", icon: ChartColumn },
  { segment: "inbox", label: "nav.inbox", icon: Inbox },
  { segment: "settings", label: "nav.settings", icon: Settings },
];

const LANGUAGE_NAMES: Record<Locale, string> = { ru: "Русский", en: "English" };

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

/** Everything inside the navy column; rendered once in the desktop sidebar and once in the mobile drawer. */
function SidebarBody({ onNavigate, ...props }: SidebarProps & { onNavigate?: () => void }) {
  const { locale, t } = useI18n();
  const pathname = usePathname();
  const [, startTransition] = useTransition();
  const base = `/${locale}/w/${props.slug}`;
  const pathAfterLocale = pathname.split("/").slice(2).join("/");
  const displayName = props.user.name?.trim() || props.user.email;

  return (
    <div className="on-dark flex h-full flex-col bg-ink text-paper">
      <div className="px-4 pt-5 pb-4">
        <Link href={base} onClick={onNavigate} className="inline-flex rounded-sm">
          <Wordmark onDark />
        </Link>
      </div>

      <div className="px-3">
        <Menu
          align="start"
          trigger={
            <button
              type="button"
              className="flex h-10 w-full items-center justify-between gap-2 rounded-md border border-paper/20 px-3 text-left font-semibold hover:bg-paper/10"
            >
              <span className="truncate">{props.workspaceName}</span>
              <ChevronsUpDown className="size-4 shrink-0 text-paper/60" aria-hidden />
            </button>
          }
        >
          <MenuLabel>{t("nav.workspaces")}</MenuLabel>
          {props.workspaces.map((space) => (
            <MenuLink key={space.slug} href={`/${locale}/w/${space.slug}`}>
              <span className="min-w-0 flex-1 truncate">{space.name}</span>
              {space.slug === props.slug ? <Check aria-hidden /> : null}
            </MenuLink>
          ))}
          <MenuSeparator />
          <MenuLink href={`/${locale}/onboarding?new`}>
            <Plus aria-hidden />
            {t("nav.newWorkspace")}
          </MenuLink>
        </Menu>
      </div>

      {props.canEdit ? (
        <div className="px-3 pt-3">
          <Link
            href={`${base}/posts/new`}
            onClick={onNavigate}
            className={cn(buttonStyles({ variant: "signal" }), "w-full")}
          >
            <Plus aria-hidden />
            {t("nav.newPost")}
          </Link>
        </div>
      ) : null}

      <nav aria-label={t("nav.menu")} className="mt-4 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <ul className="space-y-0.5">
          {NAV.map(({ segment, label, icon: Icon }) => {
            const href = segment ? `${base}/${segment}` : base;
            const active = segment ? pathname.startsWith(`${href}/`) || pathname === href : pathname === base;
            const count = segment === "inbox" ? props.inboxCount : 0;
            return (
              <li key={segment}>
                <Link
                  href={href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex h-9 items-center gap-3 rounded-md pr-2.5 pl-3 font-semibold transition-colors",
                    active ? "bg-paper/12 text-paper" : "text-paper/70 hover:bg-paper/8 hover:text-paper",
                  )}
                >
                  {/* The same yellow as the "now" marker on the day rail: you are here. */}
                  {active ? <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-signal" /> : null}
                  <Icon className="size-4 shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{t(label)}</span>
                  {count > 0 ? (
                    <span className="numerals min-w-5 rounded-full bg-signal px-1.5 text-center text-[14px] leading-5 font-bold text-ink">
                      {count > 99 ? "99+" : count}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="border-t border-paper/15 p-2">
        <Menu
          align="start"
          trigger={
            <button
              type="button"
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-paper/10"
            >
              <span
                aria-hidden
                className="numerals grid size-8 shrink-0 place-items-center rounded-full bg-paper/15 text-[15px] font-bold"
              >
                {initials(displayName)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm leading-tight font-semibold">{displayName}</span>
                {props.user.name ? (
                  <span className="block truncate text-xs leading-tight text-paper/60">{props.user.email}</span>
                ) : null}
              </span>
            </button>
          }
        >
          <MenuLabel>{t("common.language")}</MenuLabel>
          {SUPPORTED_LOCALES.map((code) => (
            <MenuLink
              key={code}
              href={`/${code}/${pathAfterLocale}`}
              onClick={() => {
                // Read by src/proxy.ts when a URL comes without a language prefix.
                document.cookie = `${LOCALE_COOKIE}=${code}; path=/; max-age=31536000; samesite=lax`;
              }}
            >
              <span className="flex-1">{LANGUAGE_NAMES[code]}</span>
              {code === locale ? <Check aria-hidden /> : null}
            </MenuLink>
          ))}
          <MenuSeparator />
          <MenuItem onSelect={() => startTransition(() => signOut(locale))}>
            <LogOut aria-hidden />
            {t("nav.signOut")}
          </MenuItem>
        </Menu>
      </div>
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const base = `/${locale}/w/${props.slug}`;

  return (
    <>
      {/* Small screens: a bar on top, the navigation in a drawer. */}
      <header className="on-dark sticky top-0 z-30 flex h-14 items-center justify-between gap-3 bg-ink px-4 text-paper lg:hidden">
        <Link href={base} className="inline-flex rounded-sm">
          <Wordmark onDark />
        </Link>
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger
            aria-label={t("nav.menu")}
            className="grid size-10 place-items-center rounded-md hover:bg-paper/10"
          >
            <MenuIcon className="size-5" aria-hidden />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/50" />
            <Dialog.Content
              aria-describedby={undefined}
              className="fixed inset-y-0 left-0 z-50 w-[min(18rem,85vw)] shadow-pop outline-none"
            >
              <Dialog.Title className="sr-only">{t("nav.menu")}</Dialog.Title>
              <SidebarBody {...props} onNavigate={() => setOpen(false)} />
              <Dialog.Close
                aria-label={t("common.close")}
                className="on-dark absolute top-4 right-3 grid size-8 place-items-center rounded-sm text-paper/70 hover:bg-paper/10 hover:text-paper"
              >
                <X className="size-4" aria-hidden />
              </Dialog.Close>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </header>

      <aside className="sticky top-0 h-dvh max-lg:hidden">
        <SidebarBody {...props} />
      </aside>
    </>
  );
}

/** The sidebar's place in the prerendered shell, before the session is known. */
export function SidebarSkeleton() {
  return (
    <>
      <div className="h-14 bg-ink lg:hidden" />
      <div className="sticky top-0 h-dvh bg-ink max-lg:hidden" aria-hidden>
        <div className="space-y-3 px-3 pt-16">
          <div className="h-10 rounded-md bg-paper/10" />
          <div className="h-10 rounded-md bg-paper/10" />
        </div>
      </div>
    </>
  );
}
