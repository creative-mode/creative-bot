// /vincular iniciar|ver, /desvincular and /vincular-admin (PLANO.md, section 6.4).
// The answers are plain functions (tested without Discord); `handleLinkingCommand` is the discord.js glue.

import {
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import { log } from "../util/log.ts";
import type { GithubLinks } from "./links.ts";
import { GITHUB_LOGIN, type GithubAccount } from "./oauth.ts";
import { START_PATH } from "./routes.ts";
import type { OAuthStates } from "./states.ts";

export const LINKING_COMMANDS: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName("vincular")
    .setDescription("Ligar a tua conta do GitHub à do Discord")
    .addSubcommand((s) => s.setName("iniciar").setDescription("Receber um link para ligar a tua conta do GitHub"))
    .addSubcommand((s) => s.setName("ver").setDescription("Ver a conta do GitHub ligada à tua"))
    .toJSON(),
  new SlashCommandBuilder().setName("desvincular").setDescription("Desligar a tua conta do GitHub").toJSON(),
  new SlashCommandBuilder()
    .setName("vincular-admin")
    .setDescription("Ligar manualmente um membro a uma conta do GitHub")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addUserOption((o) => o.setName("utilizador").setDescription("Membro do Discord").setRequired(true))
    .addStringOption((o) => o.setName("login").setDescription("Login do GitHub").setRequired(true).setMaxLength(39))
    .toJSON(),
];

export interface LinkingDeps {
  states: OAuthStates;
  links: GithubLinks;
  publicBaseUrl: string;
  /** GitHub account by login; undefined if it doesn't exist. */
  githubUser: (login: string) => Promise<GithubAccount | undefined>;
}

const profile = (login: string) => `[${login}](<https://github.com/${login}>)`;

export function createLinkingAnswers({ states, links, publicBaseUrl, githubUser }: LinkingDeps) {
  return {
    start(discordId: string): string {
      const url = `${publicBaseUrl}${START_PATH}?state=${states.create(discordId)}`;
      return [
        `Abre este link para ligar a tua conta do GitHub: <${url}>`,
        "O Discord vai pedir acesso às tuas **ligações** para confirmar a conta do GitHub do teu perfil.",
        "O link é só teu, funciona uma vez e expira em 10 minutos.",
      ].join("\n");
    },

    view(discordId: string): string {
      const link = links.get(discordId);
      return link
        ? `A tua conta está ligada ao GitHub ${profile(link.githubLogin)}.`
        : "Ainda não tens uma conta do GitHub ligada. Usa `/vincular iniciar`.";
    },

    unlink(discordId: string): string {
      return links.unlink(discordId) ? "A tua conta do GitHub foi desligada." : "Não tinhas nenhuma conta do GitHub ligada.";
    },

    async admin(targetId: string, login: string): Promise<string> {
      const clean = login.trim().replace(/^@/, "");
      if (!GITHUB_LOGIN.test(clean)) return `\`${clean}\` não é um login do GitHub válido.`;
      const account = await githubUser(clean);
      if (!account) return `Não encontrei a conta \`${clean}\` no GitHub. Nada foi guardado.`;
      const replaced = links.link(targetId, account.id, account.login);
      const note = replaced ? ` Essa conta estava ligada a <@${replaced}>, que deixou de a ter.` : "";
      return `<@${targetId}> ficou ligado ao GitHub ${profile(account.login)}.${note}`;
    },
  };
}

export type LinkingAnswers = ReturnType<typeof createLinkingAnswers>;

/** Handles the linking commands. Returns false for other commands. */
export async function handleLinkingCommand(interaction: ChatInputCommandInteraction, answers: LinkingAnswers): Promise<boolean> {
  const reply = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  const userId = interaction.user.id;

  switch (interaction.commandName) {
    case "vincular":
      await reply(interaction.options.getSubcommand() === "iniciar" ? answers.start(userId) : answers.view(userId));
      return true;
    case "desvincular":
      await reply(answers.unlink(userId));
      return true;
    case "vincular-admin": {
      // The default permission can be overridden in the server settings: check again here.
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        await reply("Só administradores podem usar este comando.");
        return true;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      let content: string;
      try {
        content = await answers.admin(interaction.options.getUser("utilizador", true).id, interaction.options.getString("login", true));
      } catch (error) {
        log.error("Vincular: falha ao consultar o GitHub.", error);
        content = "Não consegui falar com o GitHub. Tenta outra vez daqui a pouco.";
      }
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
      return true;
    }
    default:
      return false;
  }
}
