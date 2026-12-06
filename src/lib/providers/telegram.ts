import "server-only";

import { sign } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { asNumber, asRecord, asString, request, type HttpResponse } from "./http";
import {
  ProviderError,
  type AccountMetrics,
  type ApiContext,
  type ConnectedAccount,
  type FetchLike,
  type Provider,
  type PublishContext,
  type PublishResult,
  type ReplyTarget,
} from "./types";

/**
 * Telegram Bot API (https://core.telegram.org/bots/api).
 *
 * There is no OAuth: the user creates a bot with @BotFather, makes it an
 * administrator of the channel and pastes the bot token. The "access token"
 * we store is that bot token.
 *
 * Comments and private messages arrive through a webhook
 * (src/app/api/webhooks/telegram/[botId]/route.ts), not by polling.
 */

const API = "https://api.telegram.org";
const MB = 1024 * 1024;
/** Telegram downloads files it is given by URL only up to 20 MB (5 MB for photos). */
const URL_VIDEO_MAX = 20 * MB;
const URL_PHOTO_MAX = 5 * MB;
/** Uploading the bytes ourselves raises the limit to 50 MB (10 MB for photos). */
const UPLOAD_VIDEO_MAX = 50 * MB;

function apiError(res: HttpResponse): ProviderError {
  const json = asRecord(res.json);
  const description = asString(json.description) ?? `Telegram answered with HTTP ${res.status}.`;
  const code = asNumber(json.error_code) ?? res.status;

  if (code === 429) {
    return new ProviderError("rate_limited", description, {
      retryable: true,
      retryAfterSeconds: asNumber(asRecord(json.parameters).retry_after) ?? 30,
      status: 429,
    });
  }
  if (code === 401) {
    return new ProviderError("telegram_unauthorized", "The bot token no longer works. Connect the channel again.", {
      reauth: true,
      status: 401,
    });
  }
  if (code === 403) {
    return new ProviderError(
      "telegram_forbidden",
      "The bot cannot post here any more. Make it an administrator of the channel with the right to post.",
      { permission: true, status: 403 },
    );
  }
  if (code >= 500) return new ProviderError("server_error", description, { retryable: true, status: code });
  return new ProviderError("telegram_bad_request", description, { status: code });
}

async function call(
  fetchImpl: FetchLike,
  token: string,
  method: string,
  body: Record<string, unknown> | FormData,
  timeoutMs?: number,
): Promise<unknown> {
  const isForm = body instanceof FormData;
  const res = await request(fetchImpl, `${API}/bot${token}/${method}`, {
    method: "POST",
    headers: isForm ? undefined : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
    timeoutMs,
  });
  const json = asRecord(res.json);
  if (!res.ok || json.ok !== true) throw apiError(res);
  return json.result;
}

/** Accepts `@name`, `name`, `t.me/name`, `https://t.me/name` or a numeric chat id. */
export function normalizeChatTarget(input: string): string | number | null {
  const value = input.trim();
  if (value === "") return null;
  if (/^-?\d+$/.test(value)) return Number(value);
  const link = /^(?:https?:\/\/)?(?:t|telegram)\.me\/(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(value);
  const name = link ? link[1] : value.replace(/^@/, "");
  return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name) ? `@${name}` : null;
}

export function telegramPostUrl(chatId: string, username: string | null, messageId: string | number): string {
  if (username) return `https://t.me/${username}/${messageId}`;
  // Private channels: links use the id without the -100 prefix and open for members only.
  return `https://t.me/c/${chatId.replace(/^-100/, "")}/${messageId}`;
}

/** Deterministic per-bot secret that Telegram echoes back in a header on every webhook call. */
export function telegramWebhookSecret(botId: string): string {
  return sign(`telegram-webhook:${botId}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
}

export function telegramWebhookUrl(botId: string): string {
  return `${appUrl()}/api/webhooks/telegram/${botId}`;
}

/* ──────────────────────────────── publishing ──────────────────────────────── */

async function publish(ctx: PublishContext): Promise<PublishResult> {
  const token = ctx.tokens.accessToken;
  const chatId = Number(ctx.account.externalId);
  const item = ctx.media[0];
  const common = {
    chat_id: chatId,
    ...(ctx.options.silent ? { disable_notification: true } : {}),
  };

  let message: Record<string, unknown>;

  if (!item) {
    message = asRecord(await call(ctx.fetch, token, "sendMessage", { ...common, text: ctx.caption }));
  } else {
    const method = item.kind === "video" ? "sendVideo" : "sendPhoto";
    const field = item.kind === "video" ? "video" : "photo";
    const extras: Record<string, unknown> =
      item.kind === "video"
        ? {
            supports_streaming: true,
            ...(item.width ? { width: item.width } : {}),
            ...(item.height ? { height: item.height } : {}),
            ...(item.durationMs ? { duration: Math.round(item.durationMs / 1000) } : {}),
          }
        : {};
    const caption = ctx.caption ? { caption: ctx.caption } : {};
    const urlLimit = item.kind === "video" ? URL_VIDEO_MAX : URL_PHOTO_MAX;

    let sent: unknown;
    if (item.sizeBytes <= urlLimit) {
      try {
        const url = await item.url(3600);
        sent = await call(ctx.fetch, token, method, { ...common, ...caption, ...extras, [field]: url });
      } catch (error) {
        // "failed to get HTTP URL content" and friends: Telegram could not download
        // the file. Fall through and upload the bytes instead.
        if (!(error instanceof ProviderError) || error.code !== "telegram_bad_request") throw error;
      }
    }

    if (sent === undefined) {
      if (item.kind === "video" && item.sizeBytes > UPLOAD_VIDEO_MAX) {
        throw new ProviderError("telegram_file_too_large", "Telegram bots can send videos of up to 50 MB.");
      }
      const bytes = await item.read(0, item.sizeBytes - 1);
      const form = new FormData();
      for (const [key, value] of Object.entries({ ...common, ...caption, ...extras })) form.set(key, String(value));
      form.set(field, new Blob([bytes as unknown as BlobPart], { type: item.mime }), item.fileName);
      sent = await call(ctx.fetch, token, method, form, 180_000);
    }
    message = asRecord(sent);
  }

  const messageId = asString(message.message_id);
  if (!messageId) throw new ProviderError("telegram_no_message", "Telegram did not confirm the post.");
  return {
    status: "published",
    externalId: messageId,
    url: telegramPostUrl(ctx.account.externalId, ctx.account.username, messageId),
  };
}

async function accountMetrics(ctx: ApiContext): Promise<AccountMetrics> {
  // The Bot API reports the subscriber count and nothing else: no post views.
  const count = await call(ctx.fetch, ctx.tokens.accessToken, "getChatMemberCount", {
    chat_id: Number(ctx.account.externalId),
  });
  return { followers: asNumber(count) };
}

async function reply(ctx: ApiContext, to: ReplyTarget, text: string) {
  // Inbox ids are `<chat id>:<message id>` (see parseTelegramUpdate).
  const [chatId, messageId] = to.externalId.split(":").map(Number);
  if (!Number.isFinite(chatId) || !Number.isFinite(messageId)) {
    throw new ProviderError("telegram_bad_reference", "This message cannot be answered.");
  }
  const message = asRecord(
    await call(ctx.fetch, ctx.tokens.accessToken, "sendMessage", {
      chat_id: chatId,
      text,
      reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
    }),
  );
  const id = asString(message.message_id);
  if (!id) throw new ProviderError("telegram_no_message", "Telegram did not confirm the reply.");
  const date = asNumber(message.date);
  return { externalId: `${chatId}:${id}`, sentAt: date ? new Date(date * 1000) : new Date() };
}

/* ───────────────────────────────── webhook ───────────────────────────────── */

export type TelegramIncoming = {
  chatId: string;
  chatType: string;
  messageId: string;
  /** The message that opens the comment thread (the channel post as forwarded into the discussion group). */
  threadRootId: string | null;
  replyToMessageId: string | null;
  /** When the replied-to message is a forwarded channel post: that post's id in the channel. */
  channelPostId: string | null;
  authorId: string | null;
  authorName: string;
  authorIsBot: boolean;
  text: string;
  sentAt: Date;
  /** The channel post itself arriving in the discussion group; not a comment. */
  isAutomaticForward: boolean;
};

/** Extracts what the inbox needs from a Bot API `Update`; null for everything it does not handle. */
export function parseTelegramUpdate(update: unknown): TelegramIncoming | null {
  const message = asRecord(asRecord(update).message);
  const chat = asRecord(message.chat);
  const chatId = asString(chat.id);
  const messageId = asString(message.message_id);
  const date = asNumber(message.date);
  const text = asString(message.text) ?? asString(message.caption);
  if (!chatId || !messageId || !date || !text) return null;

  const from = asRecord(message.from);
  const senderChat = asRecord(message.sender_chat);
  const replyTo = asRecord(message.reply_to_message);
  const origin = asRecord(replyTo.forward_origin);
  const name =
    [asString(from.first_name), asString(from.last_name)].filter(Boolean).join(" ") ||
    asString(from.username) ||
    asString(senderChat.title) ||
    "Telegram";

  return {
    chatId,
    chatType: asString(chat.type) ?? "",
    messageId,
    threadRootId: asString(message.message_thread_id) ?? asString(replyTo.message_id) ?? null,
    replyToMessageId: asString(replyTo.message_id) ?? null,
    channelPostId: origin.type === "channel" ? (asString(origin.message_id) ?? null) : null,
    authorId: asString(from.id) ?? asString(senderChat.id) ?? null,
    authorName: name,
    authorIsBot: from.is_bot === true,
    text,
    sentAt: new Date(date * 1000),
    isAutomaticForward: message.is_automatic_forward === true,
  };
}

/* ──────────────────────────────── the adapter ──────────────────────────────── */

export const telegram: Provider = {
  id: "telegram",
  capabilities: { accountMetrics: true, postMetrics: false, comments: "reply", messages: "reply" },

  connect: {
    kind: "token",
    async connect({ token, target }, fetch): Promise<ConnectedAccount> {
      const botToken = token.trim();
      if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(botToken)) {
        throw new ProviderError("telegram_token_format", "This does not look like a bot token from @BotFather.");
      }
      const chatRef = normalizeChatTarget(target);
      if (chatRef === null) {
        throw new ProviderError("telegram_channel_format", "Enter the channel as @name, a t.me link or its numeric id.");
      }

      const bot = asRecord(await call(fetch, botToken, "getMe", {}));
      const botId = asString(bot.id);
      if (!botId) throw new ProviderError("telegram_unauthorized", "Telegram did not recognise the bot token.");

      let chat: Record<string, unknown>;
      try {
        chat = asRecord(await call(fetch, botToken, "getChat", { chat_id: chatRef }));
      } catch (error) {
        if (error instanceof ProviderError && !error.retryable && !error.reauth) {
          throw new ProviderError(
            "telegram_chat_not_found",
            "The bot cannot see this channel. Add the bot to the channel as an administrator first.",
          );
        }
        throw error;
      }
      const chatId = asString(chat.id);
      if (!chatId) throw new ProviderError("telegram_chat_not_found", "Telegram did not return the channel.");

      const member = asRecord(await call(fetch, botToken, "getChatMember", { chat_id: Number(chatId), user_id: Number(botId) }));
      const status = asString(member.status);
      const isChannel = chat.type === "channel";
      const canPost = status === "creator" || (status === "administrator" && (!isChannel || member.can_post_messages === true));
      if (!canPost) {
        throw new ProviderError(
          "telegram_not_admin",
          "Make the bot an administrator of the channel and allow it to post messages.",
        );
      }

      return {
        tokens: { accessToken: botToken },
        profile: {
          externalId: chatId,
          username: asString(chat.username),
          displayName: asString(chat.title) ?? asString(chat.username) ?? "Telegram",
          scopes: [],
          meta: {
            chatType: asString(chat.type) ?? null,
            botId,
            botUsername: asString(bot.username) ?? null,
            // Comments on channel posts live in the linked discussion group.
            linkedChatId: asString(chat.linked_chat_id) ?? null,
          },
        },
      };
    },
  },

  publish,
  accountMetrics,
  reply,

  async afterConnect(ctx) {
    const botId = asString(ctx.account.meta.botId);
    // Telegram only delivers webhooks to public HTTPS addresses.
    if (!botId || !appUrl().startsWith("https://")) return { webhook: false };
    await call(ctx.fetch, ctx.tokens.accessToken, "setWebhook", {
      url: telegramWebhookUrl(botId),
      secret_token: telegramWebhookSecret(botId),
      allowed_updates: ["message"],
    });
    return { webhook: true };
  },

  async beforeDisconnect(ctx) {
    await call(ctx.fetch, ctx.tokens.accessToken, "deleteWebhook", {});
  },
};
