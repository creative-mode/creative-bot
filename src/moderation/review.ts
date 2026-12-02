// Moderation card (PLANO.md, section 6.2): sent to the log channel at the third active strike, with
// the strike history and the buttons Banir / Timeout 24h / Perdoar.
//
// Never ban automatically: the ban only happens here, in the button handler, after checking that
// whoever clicked has BanMembers or the moderator role. The same check applies to every button.

import { ButtonStyle, ComponentType, type APIEmbed } from "discord.js";
import type { OutgoingMessage } from "../discord/gateway.ts";
import { KeyedLock } from "../util/keyedLock.ts";
import { log } from "../util/log.ts";
import type { Review, ReviewStore } from "./reviews.ts";
import type { Strike, StrikeStore } from "./strikes.ts";

export type ReviewAction = "ban" | "timeout" | "forgive";

export const REVIEW_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function reviewCustomId(action: ReviewAction, reviewId: number): string {
  return `mod:${action}:${reviewId}`;
}

export function parseReviewCustomId(id: string): { action: ReviewAction; reviewId: number } | undefined {
  const match = /^mod:(ban|timeout|forgive):(\d{1,15})$/.exec(id);
  return match ? { action: match[1] as ReviewAction, reviewId: Number(match[2]) } : undefined;
}

/** What Discord lets the bot do to members. Real implementation in ./discord.ts. */
export interface MemberActions {
  timeout(userId: string, ms: number, reason: string): Promise<void>;
  ban(userId: string, reason: string): Promise<void>;
}

export interface CardContext {
  guildId: string;
  moderatorRoleId: string;
  strikeWindowDays: number;
}

export interface Decision {
  action: ReviewAction;
  moderatorId: string;
}

const COLORS = { pending: 0xed4245, banned: 0x99aab5, timeout: 0xfee75c, dismissed: 0x57f287 } as const;

const DECISION_TEXT: Record<ReviewAction, (mod: string) => string> = {
  ban: (mod) => `Banido por <@${mod}>.`,
  timeout: (mod) => `Timeout de 24 horas aplicado por <@${mod}>.`,
  forgive: (mod) => `Perdoado por <@${mod}>: os strikes foram apagados.`,
};

function messageUrl(guildId: string, s: Strike): string {
  return `https://discord.com/channels/${guildId}/${s.channelId}/${s.messageId}`;
}

function historyText(strikes: Strike[], guildId: string): string {
  if (strikes.length === 0) return "*Sem strikes activos.*";
  const lines = strikes.map(
    (s, i) => `${i + 1}. <t:${Math.floor(s.createdAt / 1000)}:f> em <#${s.channelId}>: ${s.reason || "sem motivo"} · [mensagem](${messageUrl(guildId, s)})`,
  );
  // Embed descriptions take 4096 characters: keep the most recent strikes.
  let text = lines.join("\n");
  while (text.length > 3900 && lines.length > 1) {
    lines.shift();
    text = `…\n${lines.join("\n")}`;
  }
  return text;
}

/** The card: pending (with buttons and the moderator ping) or decided (no buttons, no ping). */
export function renderCard(review: Pick<Review, "id" | "userId">, strikes: Strike[], ctx: CardContext, decision?: Decision): OutgoingMessage {
  const embed: APIEmbed = {
    title: `Cartão de moderação #${review.id}`,
    description: historyText(strikes, ctx.guildId),
    color: decision ? COLORS[decision.action === "ban" ? "banned" : decision.action === "timeout" ? "timeout" : "dismissed"] : COLORS.pending,
    fields: [
      { name: "Membro", value: `<@${review.userId}> (${review.userId})`, inline: true },
      { name: "Strikes", value: `${strikes.length} nos últimos ${ctx.strikeWindowDays} dias`, inline: true },
      ...(decision ? [{ name: "Decisão", value: DECISION_TEXT[decision.action](decision.moderatorId) }] : []),
    ],
  };
  if (decision) return { content: "", embeds: [embed], components: [] };
  return {
    content: `<@&${ctx.moderatorRoleId}> <@${review.userId}> continua a desviar conversas do tema. Decidam o que fazer.`,
    pingRoleIds: [ctx.moderatorRoleId],
    embeds: [embed],
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          { type: ComponentType.Button, style: ButtonStyle.Danger, custom_id: reviewCustomId("ban", review.id), label: "Banir" },
          { type: ComponentType.Button, style: ButtonStyle.Primary, custom_id: reviewCustomId("timeout", review.id), label: "Timeout 24h" },
          { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: reviewCustomId("forgive", review.id), label: "Perdoar" },
        ],
      },
    ],
  };
}

export const reviewMessages = {
  notAllowed: "Só moderadores (cargo de moderação ou permissão de banir) podem usar estes botões.",
  unknown: "Este cartão já não existe.",
  alreadyDone: "Este cartão já foi tratado.",
  failed: (action: ReviewAction) =>
    action === "ban"
      ? "Não consegui banir. Confirma que o bot tem **Banir membros** e que o cargo dele está acima do membro."
      : action === "timeout"
        ? "Não consegui aplicar o timeout. O membro pode já ter saído, ou o bot precisa de **Moderar membros** com o cargo acima do dele."
        : "Não consegui perdoar. Tenta outra vez.",
};

export type ReviewAnswer = { kind: "ephemeral"; content: string } | { kind: "update"; card: OutgoingMessage };

export interface ReviewDeps {
  ctx: CardContext;
  reviews: ReviewStore;
  strikes: StrikeStore;
  members: MemberActions;
  /** Shared with the moderation service: both change the same user's strikes and card. */
  lock: KeyedLock;
  now?: () => number;
}

export function createReviewHandler(deps: ReviewDeps) {
  const { ctx, reviews, strikes, members, lock } = deps;
  const now = deps.now ?? Date.now;
  const windowStart = () => now() - ctx.strikeWindowDays * DAY_MS;

  return {
    /** A moderator clicked a card button. `canModerate`: has BanMembers or the moderator role. */
    async click(action: ReviewAction, reviewId: number, moderatorId: string, canModerate: boolean): Promise<ReviewAnswer> {
      if (!canModerate) return { kind: "ephemeral", content: reviewMessages.notAllowed };
      const found = reviews.get(reviewId);
      if (!found) return { kind: "ephemeral", content: reviewMessages.unknown };

      return lock.run(found.userId, async (): Promise<ReviewAnswer> => {
        const review = reviews.get(reviewId)!;
        if (review.status !== "pending") return { kind: "ephemeral", content: reviewMessages.alreadyDone };
        const active = strikes.list(review.userId, windowStart());
        const reason = `Cartão de moderação #${review.id}, decidido por ${moderatorId}`;
        try {
          if (action === "ban") await members.ban(review.userId, reason);
          else if (action === "timeout") await members.timeout(review.userId, REVIEW_TIMEOUT_MS, reason);
          else strikes.forgive(review.userId);
        } catch (error) {
          log.error(`Moderação: falha ao aplicar «${action}» no cartão #${review.id}.`, error);
          return { kind: "ephemeral", content: reviewMessages.failed(action) };
        }
        reviews.resolve(review.id, action === "ban" ? "banned" : action === "timeout" ? "timeout" : "dismissed");
        log.info(`Moderação: cartão #${review.id} (${review.userId}): ${action} por ${moderatorId}.`);
        return { kind: "update", card: renderCard(review, active, ctx, { action, moderatorId }) };
      });
    },
  };
}

export type ReviewHandler = ReturnType<typeof createReviewHandler>;
