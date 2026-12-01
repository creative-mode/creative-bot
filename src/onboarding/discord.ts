// discord.js glue for the onboarding: new members and panel interactions.

import { MessageFlags, type ButtonInteraction, type GuildMember, type StringSelectMenuInteraction } from "discord.js";
import type { OnboardingConfig } from "../config.ts";
import { log } from "../util/log.ts";
import { messages, parseCustomId, type OnboardingFlow } from "./panel.ts";

export async function onMemberJoined(member: GuildMember, flow: OnboardingFlow, onboarding: OnboardingConfig): Promise<void> {
  if (member.user.bot) return;
  const panel = flow.joined(member.id);
  try {
    await member.roles.add(onboarding.newMemberRoleId, "Onboarding: membro novo");
  } catch (error) {
    log.error(`Onboarding: não consegui dar o cargo «Novo» a ${member.id}.`, error);
  }
  const channel = await member.guild.channels.fetch(onboarding.welcomeChannelId);
  if (!channel?.isSendable()) throw new Error(`O canal de boas-vindas ${onboarding.welcomeChannelId} não existe ou não aceita mensagens.`);
  // The only ping: the new member, so they find their panel.
  await channel.send({ ...panel, allowedMentions: { users: [member.id] } });
  log.info(`Onboarding: painel publicado para ${member.id}.`);
}

/** Handles panel interactions. Returns false for anything else. */
export async function handleOnboardingInteraction(
  interaction: StringSelectMenuInteraction | ButtonInteraction,
  flow: OnboardingFlow,
): Promise<boolean> {
  const parsed = parseCustomId(interaction.customId);
  if (!parsed) return false;
  const ephemeral = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  const actor = interaction.user.id;

  const decision =
    parsed.action === "select" && interaction.isStringSelectMenu()
      ? flow.select(parsed.userId, actor, interaction.values)
      : parsed.action === "accept" && interaction.isButton()
        ? flow.accept(parsed.userId, actor)
        : undefined;
  if (!decision) return false;

  switch (decision.kind) {
    case "ephemeral":
      await ephemeral(decision.content);
      return true;
    case "update":
      await interaction.update({ ...decision.panel, allowedMentions: { parse: [] } });
      return true;
    case "complete": {
      await interaction.deferUpdate();
      try {
        const member = await interaction.guild!.members.fetch(parsed.userId);
        await member.roles.add(decision.addRoleIds, "Onboarding concluído");
        await member.roles.remove(decision.removeRoleIds, "Onboarding concluído");
      } catch (error) {
        log.error(`Onboarding: não consegui mudar os cargos de ${parsed.userId}.`, error);
        await interaction.followUp({ content: messages.rolesFailed, flags: MessageFlags.Ephemeral });
        return true;
      }
      flow.completed(parsed.userId);
      await interaction.editReply({ ...decision.panel, allowedMentions: { parse: [] } });
      log.info(`Onboarding: ${parsed.userId} concluiu.`);
      return true;
    }
  }
}
