// PostGateway: the only way event logic talks to Discord, so it can be tested with a fake.
// No message pings anyone unless its user IDs are listed in `pingUserIds`.

import { DiscordAPIError, MessageFlags, RESTJSONErrorCodes, type APIEmbed, type Client, type MessageCreateOptions } from "discord.js";

export interface OutgoingMessage {
  content?: string;
  embeds?: APIEmbed[];
  /** Discord user IDs that get a real notification. Every other mention is silent. */
  pingUserIds?: string[];
}

export interface PostGateway {
  /** Sends a new message and returns its ID. */
  send(channelId: string, message: OutgoingMessage): Promise<string>;
  /** Edits a message. Returns false if it no longer exists (deleted). */
  edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<boolean>;
  /** Replies to a message, without link previews; if it no longer exists, sends a plain message instead (failIfNotExists: false). */
  reply(channelId: string, messageId: string, message: OutgoingMessage): Promise<string>;
}

function options(message: OutgoingMessage): MessageCreateOptions {
  return {
    content: message.content,
    embeds: message.embeds,
    allowedMentions: { parse: [], users: message.pingUserIds ?? [], repliedUser: false },
  };
}

export class DiscordGateway implements PostGateway {
  constructor(private readonly client: Client) {}

  private async channel(channelId: string) {
    const channel = await this.client.channels.fetch(channelId);
    if (!channel?.isSendable()) throw new Error(`O canal ${channelId} não existe ou não aceita mensagens.`);
    return channel;
  }

  async send(channelId: string, message: OutgoingMessage): Promise<string> {
    const sent = await (await this.channel(channelId)).send(options(message));
    return sent.id;
  }

  async edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<boolean> {
    const channel = await this.channel(channelId);
    try {
      const { content, embeds, allowedMentions } = options(message);
      await channel.messages.edit(messageId, { content: content ?? null, embeds, allowedMentions });
      return true;
    } catch (error) {
      if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage) return false;
      throw error;
    }
  }

  async reply(channelId: string, messageId: string, message: OutgoingMessage): Promise<string> {
    const sent = await (await this.channel(channelId)).send({
      ...options(message),
      reply: { messageReference: messageId, failIfNotExists: false },
      // Replies are short texts with profile links: no link previews under them.
      flags: MessageFlags.SuppressEmbeds,
    });
    return sent.id;
  }
}
