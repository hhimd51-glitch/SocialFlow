import { and, asc, eq, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { sameSecret } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { postTargets, posts, socialAccounts } from "@/lib/db/schema";
import type { InboxEntry } from "@/lib/providers";
import { parseTelegramUpdate, telegramPostUrl, telegramWebhookSecret } from "@/lib/providers/telegram";
import { storeInboxEntries } from "@/lib/worker/sync";

/**
 * Where Telegram delivers what people write: comments in the discussion group
 * linked to a connected channel, and private messages to the bot. Registered
 * with `setWebhook` when a channel is connected (src/lib/providers/telegram.ts),
 * together with a secret that Telegram echoes back in a header on every call.
 *
 * Always answers 200 once the secret checks out: Telegram re-sends an update
 * it gets an error for, and one we cannot place will not become placeable.
 */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/webhooks/telegram/[botId]">) {
  const { botId } = await ctx.params;
  if (!/^\d{5,20}$/.test(botId)) return new Response("Not found", { status: 404 });

  const given = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!sameSecret(given, telegramWebhookSecret(botId))) return new Response("Unauthorized", { status: 401 });

  let update: unknown;
  try {
    update = await request.json();
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const done = () => Response.json({ ok: true });

  const incoming = parseTelegramUpdate(update);
  // The channel post arriving in its discussion group is ours, not a comment; bots talking are not people.
  if (!incoming || incoming.isAutomaticForward || incoming.authorIsBot) return done();

  const db = await getDb();
  const accounts = await db
    .select()
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.provider, "telegram"),
        eq(socialAccounts.status, "active"),
        sql`${socialAccounts.meta}->>'botId' = ${botId}`,
      ),
    )
    .orderBy(asc(socialAccounts.createdAt));
  if (accounts.length === 0) return done();

  const externalId = `${incoming.chatId}:${incoming.messageId}`;
  const author = { authorId: incoming.authorId ?? undefined, authorName: incoming.authorName };

  if (incoming.chatType === "private") {
    // A message to the bot itself. One bot can serve several channels; it is filed under the first.
    const entry: InboxEntry = {
      kind: "message",
      externalId,
      threadId: incoming.chatId,
      ...author,
      body: incoming.text,
      direction: "in",
      sentAt: incoming.sentAt,
    };
    await storeInboxEntries(db, accounts[0], [entry]);
    return done();
  }

  // A group message counts only when the group is the discussion group of a connected channel.
  const account = accounts.find((candidate) => String(candidate.meta.linkedChatId ?? "") === incoming.chatId);
  if (!account) return done();

  // A top-level comment answers the forwarded channel post, which tells us which of our posts it is about.
  let context: Pick<InboxEntry, "targetId" | "contextTitle" | "contextUrl"> = {};
  if (incoming.channelPostId) {
    const [target] = await db
      .select({
        id: postTargets.id,
        url: postTargets.externalUrl,
        captionOverride: postTargets.captionOverride,
        caption: posts.caption,
      })
      .from(postTargets)
      .innerJoin(posts, eq(postTargets.postId, posts.id))
      .where(and(eq(postTargets.accountId, account.id), eq(postTargets.externalId, incoming.channelPostId)));
    context = {
      targetId: target?.id,
      contextTitle: target ? (target.captionOverride ?? target.caption).split(/\r?\n/)[0].slice(0, 80) : undefined,
      contextUrl: target?.url ?? telegramPostUrl(account.externalId, account.username, incoming.channelPostId),
    };
  }

  const entry: InboxEntry = {
    kind: "comment",
    externalId,
    // One thread per channel post: every comment under it shares the root message of the discussion.
    threadId: `${incoming.chatId}:${incoming.threadRootId ?? incoming.messageId}`,
    parentExternalId: incoming.replyToMessageId ? `${incoming.chatId}:${incoming.replyToMessageId}` : undefined,
    ...context,
    ...author,
    body: incoming.text,
    direction: "in",
    sentAt: incoming.sentAt,
  };
  await storeInboxEntries(db, account, [entry]);
  return done();
}
