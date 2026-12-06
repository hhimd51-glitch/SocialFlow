import "server-only";

import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { rowsOf, type Db, type DbOrTx } from "@/lib/db";
import { postTargets, socialAccountSecrets, socialAccounts, type SocialAccount } from "@/lib/db/schema";
import { byProvider, type ProviderId } from "@/lib/domain";
import { providerFor } from "@/lib/providers";
import type { TikTokCreatorInfo } from "@/lib/providers/rules";
import {
  ProviderError,
  type AccountRef,
  type ApiContext,
  type ConnectedAccount,
  type FetchLike,
  type TokenSet,
} from "@/lib/providers/types";
import { recomputePostStatuses } from "./post-status";

export function toAccountRef(account: SocialAccount): AccountRef {
  return {
    id: account.id,
    provider: account.provider,
    externalId: account.externalId,
    username: account.username,
    meta: account.meta,
  };
}

/** Every account of the workspace, grouped by network in the usual order, oldest first within a network. */
export async function listAccounts(db: DbOrTx, workspaceId: string): Promise<SocialAccount[]> {
  const rows = await db
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.workspaceId, workspaceId))
    .orderBy(asc(socialAccounts.createdAt));
  return byProvider(rows, (account) => account.provider);
}

/** Accounts that can still be posted to (not disconnected). */
export async function listUsableAccounts(db: DbOrTx, workspaceId: string): Promise<SocialAccount[]> {
  const rows = await db
    .select()
    .from(socialAccounts)
    .where(and(eq(socialAccounts.workspaceId, workspaceId), ne(socialAccounts.status, "disabled")))
    .orderBy(asc(socialAccounts.createdAt));
  return byProvider(rows, (account) => account.provider);
}

export async function getAccount(db: DbOrTx, workspaceId: string, accountId: string): Promise<SocialAccount | null> {
  const [account] = await db
    .select()
    .from(socialAccounts)
    .where(and(eq(socialAccounts.workspaceId, workspaceId), eq(socialAccounts.id, accountId)));
  return account ?? null;
}

/**
 * Stores a freshly connected account, or refreshes an existing connection to
 * the same network identity (reconnecting after an expired grant keeps the
 * account's history).
 */
export async function saveConnectedAccount(
  db: Db,
  input: { workspaceId: string; userId: string; provider: ProviderId; connected: ConnectedAccount },
): Promise<SocialAccount> {
  const { profile, tokens } = input.connected;
  return db.transaction(async (tx) => {
    const [account] = await tx
      .insert(socialAccounts)
      .values({
        workspaceId: input.workspaceId,
        provider: input.provider,
        externalId: profile.externalId,
        username: profile.username ?? null,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl ?? null,
        scopes: profile.scopes,
        meta: profile.meta,
        connectedBy: input.userId,
      })
      .onConflictDoUpdate({
        target: [socialAccounts.workspaceId, socialAccounts.provider, socialAccounts.externalId],
        set: {
          username: profile.username ?? null,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl ?? null,
          scopes: profile.scopes,
          // Keep cached details, let fresh ones win.
          meta: sql`${socialAccounts.meta} || ${JSON.stringify(profile.meta)}::jsonb`,
          status: "active",
          sandbox: false,
          lastError: null,
          updatedAt: new Date(),
        },
      })
      .returning();

    await writeTokens(tx, account.id, tokens);
    return account;
  });
}

async function writeTokens(db: DbOrTx, accountId: string, tokens: TokenSet): Promise<void> {
  const values = {
    payload: encryptJson(tokens),
    accessExpiresAt: tokens.accessExpiresAt ? new Date(tokens.accessExpiresAt) : null,
    refreshExpiresAt: tokens.refreshExpiresAt ? new Date(tokens.refreshExpiresAt) : null,
    updatedAt: new Date(),
  };
  await db
    .insert(socialAccountSecrets)
    .values({ accountId, ...values })
    .onConflictDoUpdate({ target: socialAccountSecrets.accountId, set: values });
}

/** A pretend account for trying the product out; see src/lib/providers/sandbox.ts. */
export async function createSandboxAccount(
  db: Db,
  input: { workspaceId: string; userId: string; provider: ProviderId; name: string },
): Promise<SocialAccount> {
  const handle = input.name.trim().toLowerCase().replace(/[^a-z0-9_.]+/g, "_").replace(/^_+|_+$/g, "") || "demo";
  const [account] = await db
    .insert(socialAccounts)
    .values({
      workspaceId: input.workspaceId,
      provider: input.provider,
      externalId: `sandbox-${randomUUID()}`,
      username: handle,
      displayName: input.name.trim() || "Demo",
      sandbox: true,
      connectedBy: input.userId,
    })
    .returning();
  return account;
}

export async function markNeedsReauth(db: DbOrTx, accountId: string, message: string): Promise<void> {
  await db
    .update(socialAccounts)
    .set({ status: "needs_reauth", lastError: message, updatedAt: new Date() })
    .where(and(eq(socialAccounts.id, accountId), ne(socialAccounts.status, "disabled")));
}

/**
 * The account's tokens, refreshed first if they are about to expire.
 *
 * The secrets row is locked for the duration. TikTok rotates refresh tokens —
 * the old one dies the moment a new one is issued — so two concurrent
 * refreshes would leave one caller holding a dead token. With the lock the
 * second caller waits and then simply reads what the first one stored.
 */
export async function getFreshTokens(db: Db, account: SocialAccount, fetchImpl: FetchLike = fetch): Promise<TokenSet> {
  if (account.sandbox) return { accessToken: "sandbox" };
  const provider = providerFor(account);

  try {
    return await db.transaction(async (tx) => {
      const [row] = rowsOf<{ payload: string }>(
        await tx.execute(
          sql`select payload from ${socialAccountSecrets} where ${socialAccountSecrets.accountId} = ${account.id} for update`,
        ),
      );
      if (!row) {
        throw new ProviderError("no_credentials", "This account has no stored access. Connect it again.", {
          reauth: true,
        });
      }
      const tokens = decryptJson<TokenSet>(row.payload);
      const fresh = provider.refresh ? await provider.refresh(tokens, fetchImpl) : null;
      if (!fresh) return tokens;
      await writeTokens(tx, account.id, fresh);
      return fresh;
    });
  } catch (error) {
    if (error instanceof ProviderError && error.reauth) await markNeedsReauth(db, account.id, error.message);
    throw error;
  }
}

export async function apiContextFor(db: Db, account: SocialAccount, fetchImpl: FetchLike = fetch): Promise<ApiContext> {
  return { account: toAccountRef(account), tokens: await getFreshTokens(db, account, fetchImpl), fetch: fetchImpl };
}

/**
 * Disconnecting keeps the account row (and with it the history of what was
 * published there) but removes the stored access and cancels what was still
 * waiting to go out.
 */
export async function disconnectAccount(db: Db, workspaceId: string, accountId: string): Promise<boolean> {
  const account = await getAccount(db, workspaceId, accountId);
  if (!account) return false;

  const provider = providerFor(account);
  if (provider.beforeDisconnect && !account.sandbox) {
    // Telegram: only drop the bot's webhook when no other connected channel uses the same bot.
    const botId = account.meta.botId;
    const siblings = botId
      ? rowsOf(
          await db.execute(
            sql`select 1 from ${socialAccounts}
                where ${socialAccounts.id} <> ${account.id} and ${socialAccounts.status} <> 'disabled'
                  and ${socialAccounts.provider} = ${account.provider}
                  and ${socialAccounts.meta}->>'botId' = ${String(botId)} limit 1`,
          ),
        )
      : [];
    if (siblings.length === 0) {
      try {
        await provider.beforeDisconnect(await apiContextFor(db, account));
      } catch {
        // The grant may already be gone; disconnecting must still succeed.
      }
    }
  }

  const affected = await db.transaction(async (tx) => {
    await tx.delete(socialAccountSecrets).where(eq(socialAccountSecrets.accountId, accountId));
    await tx
      .update(socialAccounts)
      .set({ status: "disabled", lastError: null, updatedAt: new Date() })
      .where(eq(socialAccounts.id, accountId));
    const canceled = await tx
      .update(postTargets)
      .set({ status: "canceled", lockedUntil: null, lockedBy: null, updatedAt: new Date() })
      .where(and(eq(postTargets.accountId, accountId), inArray(postTargets.status, ["scheduled", "draft"])))
      .returning({ postId: postTargets.postId });
    return [...new Set(canceled.map((row) => row.postId))];
  });
  await recomputePostStatuses(db, affected);
  return true;
}

const CREATOR_INFO_TTL_MS = 10 * 60_000;

/**
 * TikTok's posting options for the account, cached on the account for a few
 * minutes so the composer does not call TikTok on every keystroke.
 */
export async function getTikTokCreatorInfo(
  db: Db,
  account: SocialAccount,
  opts: { maxAgeMs?: number } = {},
): Promise<TikTokCreatorInfo | null> {
  if (account.provider !== "tiktok") return null;
  const cached = account.meta.creatorInfo as (TikTokCreatorInfo & { fetchedAt?: number }) | undefined;
  const maxAge = opts.maxAgeMs ?? CREATOR_INFO_TTL_MS;
  if (cached?.fetchedAt && Date.now() - cached.fetchedAt < maxAge) return cached;

  const provider = providerFor(account);
  if (!provider.creatorInfo) return null;
  const info = await provider.creatorInfo(await apiContextFor(db, account));
  const stored = { ...info, fetchedAt: Date.now() };
  await db
    .update(socialAccounts)
    .set({ meta: sql`${socialAccounts.meta} || ${JSON.stringify({ creatorInfo: stored })}::jsonb` })
    .where(eq(socialAccounts.id, account.id));
  return info;
}
