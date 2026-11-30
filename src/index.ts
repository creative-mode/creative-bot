// Startup: validate env and config, open the database, start the HTTP server and the Discord client.

import { ConfigError, loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { createDiscordClient } from "./discord/client.ts";
import { GatewayStats } from "./discord/gatewayStats.ts";
import { EnvError, loadEnv, moderationEnabled } from "./env.ts";
import { startServer } from "./server.ts";
import { log } from "./util/log.ts";

async function main(): Promise<void> {
  const env = loadEnv();
  const config = await loadConfig(env.configPath);

  if (!moderationEnabled(env)) {
    log.warn("Moderação desligada: ANTHROPIC_API_KEY e CLASSIFIER_MODEL têm de estar definidas.");
  } else if (config.moderation.dryRun) {
    log.info("Moderação em modo de ensaio (moderation.dryRun = true).");
  }

  const db = openDatabase(env.databasePath);
  log.info(`Base de dados aberta em ${env.databasePath}.`);

  const gateway = new GatewayStats();
  const client = createDiscordClient(config.guildId, gateway);

  const server = startServer({
    port: env.port,
    health: () => ({
      discord: client.isReady() ? "ready" : "connecting",
      gateway: { pingMs: client.ws.ping, ...gateway.snapshot() },
    }),
  });
  log.info(`Servidor HTTP a ouvir na porta ${server.port}.`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} recebido, a encerrar.`);
    await server.stop();
    await client.destroy();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await client.login(env.discordToken);
}

main().catch((error: unknown) => {
  if (error instanceof EnvError || error instanceof ConfigError) {
    log.error(error.message);
  } else {
    log.error("Falha no arranque.", error);
  }
  process.exit(1);
});
