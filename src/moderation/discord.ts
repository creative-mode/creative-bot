// discord.js glue for off-topic moderation: turns a Message into IncomingMessage, applies timeouts and
// bans, and answers the moderation card buttons.

import { MessageFlags, PermissionFlagsBits, type ButtonInteraction, type Client, type Message } from "discord.js";
import type { ChatLine } from "./classifier.ts";
import { parseReviewCustomId, type MemberActions, type ReviewHandler } from "./review.ts";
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

export class DiscordMembers implements MemberActions {
  constructor(
    private readonly client: Client,
    private readonly guildId: string,
  ) {}

  async timeout(userId: string, ms: number, reason: string): Promise<void> {
    const guild = await this.client.guilds.fetch(this.guildId);
    const member = await guild.members.fetch(userId);
    await member.timeout(ms, reason);
  }

  async ban(userId: string, reason: string): Promise<void> {
    // Works even if the user already left the server.
    const guild = await this.client.guilds.fetch(this.guildId);
    await guild.bans.create(userId, { reason });
  }
}

/** Handles moderation card buttons. Returns false for anything else. */
export async function handleReviewInteraction(interaction: ButtonInteraction, handler: ReviewHandler, moderatorRoleId: string): Promise<boolean> {
  const parsed = parseReviewCustomId(interaction.customId);
  if (!parsed || !interaction.inCachedGuild()) return false;
  // Checked here, from the member who clicked: BanMembers or the moderator role.
  const canModerate = interaction.member.permissions.has(PermissionFlagsBits.BanMembers) || interaction.member.roles.cache.has(moderatorRoleId);

  await interaction.deferUpdate();
  const answer = await handler.click(parsed.action, parsed.reviewId, interaction.user.id, canModerate);
  if (answer.kind === "ephemeral") {
    await interaction.followUp({ content: answer.content, flags: MessageFlags.Ephemeral });
  } else {
    const { content, embeds, components } = answer.card;
    await interaction.editReply({ content: content ?? null, embeds, components, allowedMentions: { parse: [] } });
  }
  return true;
}
