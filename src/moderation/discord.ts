// discord.js glue for off-topic moderation: turns a Message into IncomingMessage.

import { PermissionFlagsBits, type Message } from "discord.js";
import type { ChatLine } from "./classifier.ts";
import type { IncomingMessage, ModerationService } from "./service.ts";

function displayName(message: Message): string {
  return message.member?.displayName ?? message.author.globalName ?? message.author.username;
}

/** Returns undefined for messages moderation never looks at (DMs, other servers, system messages). */
export function toIncoming(message: Message, guildId: string, moderatorRoleId: string): IncomingMessage | undefined {
  if (!message.inGuild() || message.guildId !== guildId || message.system) return undefined;
  const channel = message.channel;
  const member = message.member;
  const isModerator =
    member !== null && (member.roles.cache.has(moderatorRoleId) || member.permissionsIn(channel).has(PermissionFlagsBits.ManageMessages));

  return {
    id: message.id,
    channelId: message.channelId,
    parentChannelId: channel.isThread() ? (channel.parentId ?? undefined) : undefined,
    authorId: message.author.id,
    authorName: displayName(message),
    authorIsBot: message.author.bot || message.webhookId !== null,
    authorIsModerator: isModerator,
    content: message.content,
    url: message.url,
    async loadContext(limit: number): Promise<ChatLine[]> {
      const earlier = await channel.messages.fetch({ limit, before: message.id });
      return [...earlier.values()]
        .filter((m) => !m.system && m.content.trim().length > 0)
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
        .map((m) => ({ author: displayName(m), content: m.content }));
    },
  };
}

export async function onMessage(message: Message, service: ModerationService, guildId: string, moderatorRoleId: string): Promise<void> {
  const incoming = toIncoming(message, guildId, moderatorRoleId);
  if (!incoming) return;
  // Cheap check first: most messages are in channels nobody watches.
  if (service.purposeOf(incoming) === undefined) return;
  await service.handle(incoming);
}
