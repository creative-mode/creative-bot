// discord.js client setup. Gateway events are logged so reconnections can be checked (issue #8).

import { Client, Events, GatewayIntentBits } from "discord.js";
import { log } from "../util/log.ts";
import type { GatewayStats } from "./gatewayStats.ts";

export function createDiscordClient(guildId: string, stats: GatewayStats): Client {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers, // privileged: Server Members
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent, // privileged: Message Content
    ],
  });

  client.once(Events.ClientReady, (ready) => {
    log.info(`Discord: ligado como ${ready.user.tag}.`);
    if (!ready.guilds.cache.has(guildId)) {
      log.warn(`Discord: o bot não está no servidor ${guildId} (guildId em config.json).`);
    }
  });
  client.on(Events.ShardReady, (id) => {
    stats.ready();
    log.info(`Discord: shard ${id} pronto (nova sessão).`);
  });
  client.on(Events.ShardResume, (id, replayed) => {
    stats.resumed();
    log.info(`Discord: shard ${id} retomado (${replayed} eventos repetidos).`);
  });
  client.on(Events.ShardReconnecting, (id) => {
    stats.reconnectingStarted();
    log.warn(`Discord: shard ${id} a reconectar.`);
  });
  client.on(Events.ShardDisconnect, (event, id) => {
    stats.disconnected();
    log.warn(`Discord: shard ${id} desligado (código ${event.code}).`);
  });
  client.on(Events.ShardError, (error, id) => {
    stats.error();
    log.error(`Discord: erro no shard ${id}.`, error);
  });
  client.on(Events.Warn, (message) => log.warn(`Discord: ${message}`));
  client.on(Events.Error, (error) => log.error("Discord: erro no cliente.", error));

  return client;
}
