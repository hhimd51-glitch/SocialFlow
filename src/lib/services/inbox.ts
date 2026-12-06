import "server-only";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { inboxItems, socialAccounts } from "@/lib/db/schema";
import type { InboxKind, InboxStatus, ProviderId } from "@/lib/domain";
import { providerFor } from "@/lib/providers";
import { ProviderError } from "@/lib/providers/types";
import { apiContextFor, markNeedsReauth } from "./accounts";

export type InboxItemView = {
  id: string;
  kind: InboxKind;
  status: InboxStatus;
  provider: ProviderId;
  accountId: string;
  accountName: string;
  authorName: string;
  authorAvatarUrl: string | null;
  body: string;
  sentAt: Date;
  contextTitle: string | null;
  contextUrl: string | null;
  /** Whether this network lets us answer this kind of item. */
  canReply: boolean;
  replies: { id: string; body: string; sentAt: Date }[];
};

export async function listInbox(
  db: DbOrTx,
  workspaceId: string,
  opts: { status: InboxStatus; limit?: number },
): Promise<InboxItemView[]> {
  const rows = await db
    .select({ item: inboxItems, account: socialAccounts })
    .from(inboxItems)
    .innerJoin(socialAccounts, eq(inboxItems.accountId, socialAccounts.id))
    .where(
      and(eq(inboxItems.workspaceId, workspaceId), eq(inboxItems.direction, "in"), eq(inboxItems.status, opts.status)),
    )
    .orderBy(desc(inboxItems.sentAt))
    .limit(opts.limit ?? 100);
  if (rows.length === 0) return [];

  // Our own answers, to show under what they answered.
  const accountIds = [...new Set(rows.map((r) => r.item.accountId))];
  const outgoing = await db
    .select()
    .from(inboxItems)
    .where(
      and(eq(inboxItems.workspaceId, workspaceId), eq(inboxItems.direction, "out"), inArray(inboxItems.accountId, accountIds)),
    )
    .orderBy(inboxItems.sentAt);

  return rows.map(({ item, account }) => {
    const provider = providerFor(account);
    const support = item.kind === "comment" ? provider.capabilities.comments : provider.capabilities.messages;
    const replies = outgoing.filter(
      (out) =>
        out.accountId === item.accountId &&
        out.threadId === item.threadId &&
        // Comments: a reply names the comment it answers. Messages: anything we sent afterwards in the chat.
        (item.kind === "comment" ? out.parentExternalId === item.externalId : out.sentAt >= item.sentAt),
    );
    return {
      id: item.id,
      kind: item.kind,
      status: item.status,
      provider: account.provider,
      accountId: account.id,
      accountName: account.displayName,
      authorName: item.authorName,
      authorAvatarUrl: item.authorAvatarUrl,
      body: item.body,
      sentAt: item.sentAt,
      contextTitle: item.contextTitle,
      contextUrl: item.contextUrl,
      canReply: support === "reply" && account.status === "active",
      replies: replies.map((r) => ({ id: r.id, body: r.body, sentAt: r.sentAt })),
    };
  });
}

export async function countOpenInbox(db: DbOrTx, workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(inboxItems)
    .where(and(eq(inboxItems.workspaceId, workspaceId), eq(inboxItems.direction, "in"), eq(inboxItems.status, "open")));
  return Number(row?.count ?? 0);
}

export async function setInboxStatus(db: DbOrTx, workspaceId: string, itemId: string, status: InboxStatus): Promise<void> {
  await db
    .update(inboxItems)
    .set({ status })
    .where(and(eq(inboxItems.workspaceId, workspaceId), eq(inboxItems.id, itemId), eq(inboxItems.direction, "in")));
}

export type ReplyResult = { ok: true } | { ok: false; error: "not_found" | "not_supported" | "empty" | "failed"; message?: string };

/** Sends an answer through the network, records it, and marks the item as handled. */
export async function replyToItem(db: Db, workspaceId: string, itemId: string, text: string): Promise<ReplyResult> {
  const body = text.trim();
  if (!body) return { ok: false, error: "empty" };

  const [row] = await db
    .select({ item: inboxItems, account: socialAccounts })
    .from(inboxItems)
    .innerJoin(socialAccounts, eq(inboxItems.accountId, socialAccounts.id))
    .where(and(eq(inboxItems.workspaceId, workspaceId), eq(inboxItems.id, itemId), eq(inboxItems.direction, "in")));
  if (!row) return { ok: false, error: "not_found" };
  const { item, account } = row;

  const provider = providerFor(account);
  const support = item.kind === "comment" ? provider.capabilities.comments : provider.capabilities.messages;
  if (!provider.reply || support !== "reply" || account.status !== "active") return { ok: false, error: "not_supported" };

  try {
    const ctx = await apiContextFor(db, account);
    const sent = await provider.reply(ctx, { kind: item.kind, externalId: item.externalId, threadId: item.threadId }, body);
    await db.transaction(async (tx) => {
      await tx
        .insert(inboxItems)
        .values({
          workspaceId,
          accountId: account.id,
          kind: item.kind,
          externalId: sent.externalId,
          threadId: item.threadId,
          parentExternalId: item.externalId,
          targetId: item.targetId,
          contextTitle: item.contextTitle,
          contextUrl: item.contextUrl,
          authorName: account.displayName,
          body,
          direction: "out",
          status: "done",
          sentAt: sent.sentAt,
        })
        .onConflictDoNothing();
      await tx.update(inboxItems).set({ status: "done" }).where(eq(inboxItems.id, item.id));
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.reauth) await markNeedsReauth(db, account.id, error.message);
      return { ok: false, error: "failed", message: error.message };
    }
    throw error;
  }
}
