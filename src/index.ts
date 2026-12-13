// Startup: validate env and config, open the database, start the HTTP server and the Discord client.

import { ConfigError, loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { Events, MessageFlags } from "discord.js";
import { createDiscordClient } from "./discord/client.ts";
import { DiscordGateway } from "./discord/gateway.ts";
import { GatewayStats } from "./discord/gatewayStats.ts";
import { EnvError, loadEnv, moderationEnabled } from "./env.ts";
import { DeliveryStore } from "./github/deliveries.ts";
import { GithubEffects } from "./github/effects.ts";
import { createGithubHandler } from "./github/handlers.ts";
import { GithubMessageStore } from "./github/messages.ts";
import { createGithubWebhook } from "./github/routes.ts";
import { createLinkingAnswers, handleLinkingCommand, LINKING_COMMANDS } from "./linking/commands.ts";
import { GithubLinks } from "./linking/links.ts";
import { createDiscordOAuth, githubUserByLogin } from "./linking/oauth.ts";
import { CALLBACK_PATH, linkingRoutes } from "./linking/routes.ts";
import { OAuthStates } from "./linking/states.ts";
import { createOpenAIClassifier } from "./moderation/classifier.ts";
import { DiscordMembers, handleReviewInteraction, onMessage } from "./moderation/discord.ts";
import { createReviewHandler, type ReviewHandler } from "./moderation/review.ts";
import { ReviewStore } from "./moderation/reviews.ts";
import { createModerationService } from "./moderation/service.ts";
import { StrikeStore } from "./moderation/strikes.ts";
import { handleOnboardingInteraction, onMemberJoined } from "./onboarding/discord.ts";
import { createOnboardingFlow } from "./onboarding/panel.ts";
import { OnboardingStore } from "./onboarding/store.ts";
import { startServer } from "./server.ts";
import { KeyedLock } from "./util/keyedLock.ts";
import { log } from "./util/log.ts";

async function main(): Promise<void> {
  const env = loadEnv();
  const config = await loadConfig(env.configPath);

  if (!moderationEnabled(env)) {
    log.warn("Moderação desligada: CLASSIFIER_BASE_URL, CLASSIFIER_API_KEY e CLASSIFIER_MODEL têm de estar definidas.");
  } else if (config.moderation.dryRun) {
    log.info(`Moderação em modo de ensaio (moderation.dryRun = true), modelos: ${env.classifierModels.join(", ")}.`);
  } else {
    log.warn(`Moderação ACTIVA (moderation.dryRun = false): avisos, timeouts e cartões a sério. Modelos: ${env.classifierModels.join(", ")}.`);
  }

  const db = openDatabase(env.databasePath);
  log.info(`Base de dados aberta em ${env.databasePath}.`);

  const gateway = new GatewayStats();
  const client = createDiscordClient(config.guildId, gateway);

  const deliveries = new DeliveryStore(db);
  const purgeDeliveries = () => {
    const purged = deliveries.purge();
    if (purged > 0) log.info(`GitHub: ${purged} entregas com mais de 7 dias apagadas.`);
  };
  purgeDeliveries();
  setInterval(purgeDeliveries, 24 * 60 * 60 * 1000).unref();

  const links = new GithubLinks(db);
  const states = new OAuthStates(db);
  const purgeStates = () => states.purge();
  purgeStates();
  setInterval(purgeStates, 60 * 60 * 1000).unref();

  const linking = createLinkingAnswers({ states, links, publicBaseUrl: env.publicBaseUrl, githubUser: (login) => githubUserByLogin(login) });
  const oauth = createDiscordOAuth({
    clientId: env.discordClientId,
    clientSecret: env.discordClientSecret,
    redirectUri: `${env.publicBaseUrl}${CALLBACK_PATH}`,
  });

  // Slash commands are registered per guild, so changes show up at once.
  client.once(Events.ClientReady, async (ready) => {
    try {
      await ready.application.commands.set(LINKING_COMMANDS, config.guildId);
      log.info(`Discord: ${LINKING_COMMANDS.length} comandos registados no servidor.`);
    } catch (error) {
      log.error("Discord: falha ao registar os comandos.", error);
    }
  });
  const onboarding = createOnboardingFlow(new OnboardingStore(db), config.onboarding, config.products);
  client.on(Events.GuildMemberAdd, (member) => {
    if (member.guild.id !== config.guildId) return;
    onMemberJoined(member, onboarding, config.onboarding).catch((error) => log.error(`Onboarding: falha com ${member.id}.`, error));
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (interaction.isStringSelectMenu() || interaction.isButton()) {
      try {
        const handled = interaction.isButton() && (await handleReviewInteraction(interaction, reviewHandler, config.moderation.moderatorRoleId));
        if (!handled) await handleOnboardingInteraction(interaction, onboarding);
      } catch (error) {
        log.error(`Discord: falha na interacção ${interaction.customId}.`, error);
        const content = "Algo correu mal. Tenta outra vez daqui a pouco.";
        if (interaction.deferred || interaction.replied) await interaction.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
        else await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
      }
      return;
    }
    if (!interaction.isChatInputCommand()) return;
    try {
      await handleLinkingCommand(interaction, linking);
    } catch (error) {
      log.error(`Discord: falha no comando /${interaction.commandName}.`, error);
      const content = "Algo correu mal. Tenta outra vez daqui a pouco.";
      if (interaction.deferred || interaction.replied) await interaction.editReply({ content }).catch(() => undefined);
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  });

  // Card buttons work even with the classifier off, so pending cards can still be decided.
  const strikes = new StrikeStore(db);
  const reviews = new ReviewStore(db);
  const members = new DiscordMembers(client, config.guildId);
  const moderationLock = new KeyedLock(); // per user: shared by the service and the card buttons
  const reviewHandler: ReviewHandler = createReviewHandler({
    ctx: { guildId: config.guildId, moderatorRoleId: config.moderation.moderatorRoleId, strikeWindowDays: config.moderation.strikeWindowDays },
    reviews,
    strikes,
    members,
    lock: moderationLock,
  });

  if (moderationEnabled(env)) {
    const moderation = createModerationService({
      config: config.moderation,
      products: config.products,
      classifier: createOpenAIClassifier({ baseURL: env.classifierBaseUrl!, apiKey: env.classifierApiKey!, models: env.classifierModels }),
      strikes,
      reviews,
      gateway: new DiscordGateway(client),
      members,
      guildId: config.guildId,
      lock: moderationLock,
    });
    client.on(Events.MessageCreate, (message) => {
      onMessage(message, moderation, config.guildId, config.moderation.moderatorRoleId).catch((error) =>
        log.error(`Moderação: falha com a mensagem ${message.id}.`, error),
      );
    });
  }

  const githubGateway = new DiscordGateway(client);
  const github = createGithubWebhook({
    secret: env.githubWebhookSecret,
    isReady: () => client.isReady(),
    config,
    deliveries,
    handle: createGithubHandler({
      gateway: githubGateway,
      effects: new GithubEffects(db, githubGateway),
      messages: new GithubMessageStore(db),
      links,
    }),
  });

  client.on(Events.ClientReady, github.start);
  client.on(Events.ShardResume, github.start);

  const server = startServer({
    port: env.port,
    routes: { ...github.routes, ...linkingRoutes({ states, links, oauth }) },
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
    github.stop();
    await server.stop();
    await github.idle();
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
