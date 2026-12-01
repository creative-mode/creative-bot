// Onboarding panel (PLANO.md, section 6.3). Rendering and decisions are pure; the discord.js glue
// (roles, messages, interactions) lives in ./discord.ts.

import {
  ButtonStyle,
  ComponentType,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
  type APIEmbed,
} from "discord.js";
import type { OnboardingConfig, Product } from "../config.ts";
import type { OnboardingStore } from "./store.ts";

export const COLOR = 0x5865f2;

export type PanelAction = "select" | "accept";

export function customId(action: PanelAction, userId: string): string {
  return `onb:${action}:${userId}`;
}

export function parseCustomId(id: string): { action: PanelAction; userId: string } | undefined {
  const match = /^onb:(select|accept):(\d{17,20})$/.exec(id);
  return match ? { action: match[1] as PanelAction, userId: match[2]! } : undefined;
}

export interface PanelMessage {
  content: string;
  embeds: APIEmbed[];
  components: APIActionRowComponent<APIComponentInMessageActionRow>[];
}

export function renderPanel(userId: string, onboarding: OnboardingConfig, products: Product[], selected: string[]): PanelMessage {
  const chosen = new Set(selected);
  return {
    content: `Olá, <@${userId}>! Bem-vindo(a) ao servidor.`,
    embeds: [
      {
        title: "Regras",
        description: onboarding.rules.map((rule, i) => `${i + 1}. ${rule}`).join("\n"),
        color: COLOR,
        fields: [
          {
            name: "Como entrar",
            value: "Escolhe no menu os produtos em que trabalhas e carrega em **Aceito as regras**. Só vais ver os canais desses produtos.",
          },
        ],
      },
    ],
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.StringSelect,
            custom_id: customId("select", userId),
            placeholder: "Escolhe os teus produtos",
            min_values: 0,
            max_values: products.length,
            options: products.map((p) => ({ label: p.name, value: p.id, default: chosen.has(p.id) })),
          },
        ],
      },
      {
        type: ComponentType.ActionRow,
        components: [{ type: ComponentType.Button, custom_id: customId("accept", userId), style: ButtonStyle.Success, label: "Aceito as regras" }],
      },
    ],
  };
}

export function renderDone(userId: string, products: Product[]): PanelMessage {
  const names = products.map((p) => `**${p.name}**`).join(", ");
  return {
    content: `<@${userId}> aceitou as regras e entrou em ${names}. Bem-vindo(a)!`,
    embeds: [],
    components: [],
  };
}

export const messages = {
  notOwner: "Este painel é de outro membro. Se acabaste de entrar, usa o painel que tem o teu nome.",
  noProduct: "Escolhe pelo menos um produto no menu antes de aceitar as regras.",
  alreadyDone: "Já concluíste o onboarding.",
  unknown: "Este painel já não é válido. Pede ajuda a um moderador.",
  rolesFailed: "Não consegui atribuir os cargos. Avisa um moderador (o cargo do bot tem de estar acima dos outros).",
};

/** What the bot must do in answer to a panel interaction. */
export type Decision =
  | { kind: "ephemeral"; content: string }
  | { kind: "update"; panel: PanelMessage }
  | { kind: "complete"; addRoleIds: string[]; removeRoleIds: string[]; panel: PanelMessage };

export function createOnboardingFlow(store: OnboardingStore, onboarding: OnboardingConfig, products: Product[]) {
  const byId = new Map(products.map((p) => [p.id, p]));

  function guard(owner: string, actorId: string): Decision | undefined {
    if (owner !== actorId) return { kind: "ephemeral", content: messages.notOwner };
    const state = store.get(owner);
    if (!state) return { kind: "ephemeral", content: messages.unknown };
    if (state.status === "completed") return { kind: "ephemeral", content: messages.alreadyDone };
    return undefined;
  }

  return {
    /** A member joined: start their onboarding and give the panel to publish. */
    joined(userId: string): PanelMessage {
      store.start(userId);
      return renderPanel(userId, onboarding, products, []);
    },

    select(owner: string, actorId: string, values: string[]): Decision {
      const blocked = guard(owner, actorId);
      if (blocked) return blocked;
      const selected = products.map((p) => p.id).filter((id) => values.includes(id)); // known ids, config order
      store.select(owner, selected);
      return { kind: "update", panel: renderPanel(owner, onboarding, products, selected) };
    },

    accept(owner: string, actorId: string): Decision {
      const blocked = guard(owner, actorId);
      if (blocked) return blocked;
      const chosen = store.get(owner)!.selected.flatMap((id) => byId.get(id) ?? []);
      if (chosen.length === 0) return { kind: "ephemeral", content: messages.noProduct };
      return {
        kind: "complete",
        addRoleIds: [...chosen.map((p) => p.roleId), onboarding.memberRoleId],
        removeRoleIds: [onboarding.newMemberRoleId],
        panel: renderDone(owner, chosen),
      };
    },

    /** Call once the roles were changed. */
    completed(owner: string): void {
      store.complete(owner);
    },
  };
}

export type OnboardingFlow = ReturnType<typeof createOnboardingFlow>;
