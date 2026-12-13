// PostGateway: the only way event logic talks to Discord, so it can be tested with a fake.
// No message pings anyone unless its user IDs are listed in `pingUserIds`.

import {
  DiscordAPIError,
  MessageFlags,
  RESTJSONErrorCodes,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
  type APIEmbed,
  type Client,
  type MessageCreateOptions,
} from "discord.js";

export interface OutgoingMessage {
  content?: string;
  embeds?: APIEmbed[];
  /** Discord user IDs that get a real notification. Every other mention is silent. */
  pingUserIds?: string[];
  /** Discord role IDs that get a real notification (moderation cards ping the moderator role). */
  pingRoleIds?: string[];
  /** Buttons and menus. Omitted on edit: the message keeps its components; [] removes them. */
  components?: APIActionRowComponent<APIComponentInMessageActionRow>[];
}

export interface PostGateway {
  /** Sends a new message and returns its ID. */
  send(channelId: string, message: OutgoingMessage, nonce?: string): Promise<string>;
  /** Looks for a positive match in the bot's own messages. */
  findEffect?(channelId: string, marker: string, targetId?: string): Promise<string | undefined>;
  /** Edits a message. Returns false if it no longer exists (deleted). */
  edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<boolean>;
  /** Replies to a message, without link previews; if it no longer exists, sends a plain message instead (failIfNotExists: false). */
  reply(channelId: string, messageId: string, message: OutgoingMessage, nonce?: string): Promise<string>;
}

function options(message: OutgoingMessage): MessageCreateOptions {
  return {
    content: message.content,
    embeds: message.embeds,
    components: message.components,
    allowedMentions: { parse: [], users: message.pingUserIds ?? [], roles: message.pingRoleIds ?? [], repliedUser: false },
  };
}

export class DiscordGateway implements PostGateway {
  constructor(private readonly client: Client) {}

  private async channel(channelId: string) {
    const channel = await this.client.channels.fetch(channelId);
    if (!channel?.isSendable()) throw new Error(`O canal ${channelId} não existe ou não aceita mensagens.`);
    return channel;
  }

  async send(channelId: string, message: OutgoingMessage, nonce?: string): Promise<string> {
    const sent = await (await this.channel(channelId)).send({ ...options(message), nonce, enforceNonce: nonce === undefined ? undefined : true });
    return sent.id;
  }

  async findEffect(channelId: string, marker: string, targetId?: string): Promise<string | undefined> {
    const channel = await this.channel(channelId);
    const authorId = this.client.user?.id;
    const matches = (message: { author: { id: string }; content: string; embeds: readonly { footer: { text: string } | null }[] }) =>
      authorId !== undefined && message.author.id === authorId &&
      (message.content.endsWith(`\n[github:${marker}]`) ||
        message.embeds.some(embed => embed.footer?.text.endsWith(` · github:${marker}`)));

    if (targetId) {
      const message = await channel.messages.fetch({ message: targetId, force: true, cache: false });
      return matches(message) ? message.id : undefined;
    }
    const messages = await channel.messages.fetch({ limit: 100, cache: false });
    const candidates = messages.filter(matches);
    return candidates.size === 1 ? candidates.first()!.id : undefined;
  }

  async edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<boolean> {
    const channel = await this.channel(channelId);
    try {
      const { content, embeds, components, allowedMentions } = options(message);
      await channel.messages.edit(messageId, { content: content ?? null, embeds, components, allowedMentions });
      return true;
    } catch (error) {
      if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage) return false;
      throw error;
    }
  }

  async reply(channelId: string, messageId: string, message: OutgoingMessage, nonce?: string): Promise<string> {
    const sent = await (await this.channel(channelId)).send({
      ...options(message),
      nonce,
      enforceNonce: nonce === undefined ? undefined : true,
      reply: { messageReference: messageId, failIfNotExists: false },
      // Replies are short texts with profile links: no link previews under them.
      flags: MessageFlags.SuppressEmbeds,
    });
    return sent.id;
  }
}
