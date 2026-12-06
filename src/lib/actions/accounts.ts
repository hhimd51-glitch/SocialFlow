"use server";

import { eq, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { socialAccounts } from "@/lib/db/schema";
import { isProviderId } from "@/lib/domain";
import { isSandboxEnabled } from "@/lib/env";
import { translatorFor } from "@/lib/i18n";
import { getProvider, ProviderError } from "@/lib/providers";
import { apiContextFor, createSandboxAccount, disconnectAccount, saveConnectedAccount } from "@/lib/services/accounts";
import { fail, inWorkspace, localeOf, type Result } from "./shared";
import { isUuid } from "@/lib/utils";

const telegramInput = z.object({ token: z.string().max(200), channel: z.string().max(200) });

/** Telegram has no OAuth: the bot token and the channel are typed in. */
export async function connectTelegramAction(slug: string, input: unknown): Promise<Result<{ name: string }>> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    const parsed = telegramInput.safeParse(input);
    if (!parsed.success) return fail("telegram_token_format");
    const provider = getProvider("telegram");
    if (provider.connect.kind !== "token") return fail("not_configured");

    try {
      const connected = await provider.connect.connect(
        { token: parsed.data.token, target: parsed.data.channel },
        fetch,
      );
      const account = await saveConnectedAccount(db, {
        workspaceId: access.workspace.id,
        userId: access.user.id,
        provider: "telegram",
        connected,
      });
      if (provider.afterConnect) {
        // Registers the bot's webhook, which is how comments and messages arrive.
        const extra = await provider.afterConnect(await apiContextFor(db, account));
        if (extra) {
          await db
            .update(socialAccounts)
            .set({ meta: sql`${socialAccounts.meta} || ${JSON.stringify(extra)}::jsonb` })
            .where(eq(socialAccounts.id, account.id));
        }
      }
      refresh();
      return { ok: true, name: account.displayName };
    } catch (error) {
      if (error instanceof ProviderError) return fail(error.code, error.message);
      throw error;
    }
  });
}

export async function addSandboxAccountAction(
  slug: string,
  provider: unknown,
  localeInput: unknown,
): Promise<Result<{ name: string }>> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    if (!isSandboxEnabled()) return fail("sandbox_disabled");
    if (typeof provider !== "string" || !isProviderId(provider)) return fail("not_configured");
    const t = translatorFor(localeOf(localeInput));
    const account = await createSandboxAccount(db, {
      workspaceId: access.workspace.id,
      userId: access.user.id,
      provider,
      name: t("accounts.sandboxName", { network: t(`providers.${provider}`) }),
    });
    refresh();
    return { ok: true, name: account.displayName };
  });
}

export async function disconnectAccountAction(slug: string, accountId: unknown): Promise<Result> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    if (!isUuid(accountId)) return fail("notFound");
    const done = await disconnectAccount(db, access.workspace.id, accountId);
    if (!done) return fail("notFound");
    refresh();
    return { ok: true };
  });
}
