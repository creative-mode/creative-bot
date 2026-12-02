// Off-topic moderation (PLANO.md, section 6.2). Receives plain message facts (the discord.js glue is in
// ./discord.ts), decides whether to classify, records the strike and escalates.
//
// Escalation by active strikes (last strikeWindowDays): 1 → public warning; 2 → timeout + warning;
// 3+ → moderation card (./review.ts), or a new timeout if the user already has a pending card.
// Dry run (moderation.dryRun, the default) does none of that: it only writes to the log channel what
// it would have done, and its strikes have dry_run = 1 and never count. Never bans: see ./review.ts.

import type { ModerationConfig, Product } from "../config.ts";
import type { PostGateway } from "../discord/gateway.ts";
import { KeyedLock } from "../util/keyedLock.ts";
import { log } from "../util/log.ts";
import { describe, type ChatLine, type Classification, type Classifier } from "./classifier.ts";
import { renderCard, type CardContext, type MemberActions } from "./review.ts";
import type { ReviewStore } from "./reviews.ts";
import type { StrikeStore } from "./strikes.ts";

export interface IncomingMessage {
  id: string;
  /** Channel (or thread) the message was sent in. */
  channelId: string;
  /** Parent channel when the message is in a thread: threads follow the parent's purpose. */
  parentChannelId?: string;
  authorId: string;
  authorName: string;
  authorIsBot: boolean;
  /** Has the moderator role or ManageMessages in the channel. */
  authorIsModerator: boolean;
  content: string;
  url: string;
  /** Loads up to `limit` earlier messages, oldest first. Only called when the message is classified. */
  loadContext(limit: number): Promise<ChatLine[]>;
}

export type Outcome =
  | { kind: "skipped"; why: "not_watched" | "bot" | "moderator" | "too_short" }
  | { kind: "cooldown" }
  | { kind: "error" }
  | { kind: "on_topic"; result: Classification }
  | { kind: "below_threshold"; result: Classification }
  | { kind: "flagged"; result: Classification; strikeId: number; strikeNumber: number; action: Action };

/** What the escalation did (or, in dry run, would have done). */
export type Action = "warned" | "timed_out" | "card" | "card_updated";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Channel id → purpose, for every watched channel of every product. */
export function watchedPurposes(products: Product[]): Map<string, string> {
  return new Map(products.flatMap((p) => p.watchedChannels.map((w) => [w.channelId, w.purpose] as const)));
}

/** "0,91" */
export function formatConfidence(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

/** Escalation step for the n-th active strike (PLANO.md, escalation table). */
export function escalation(strikeNumber: number, hasPendingCard: boolean): Action {
  if (strikeNumber <= 1) return "warned";
  if (strikeNumber === 2) return "timed_out";
  return hasPendingCard ? "card_updated" : "card";
}

/** Dry-run log text: what the real moderation would do. */
export function wouldDo(action: Action, config: ModerationConfig): string {
  if (action === "warned") return "teria avisado";
  if (action === "timed_out") return `teria aplicado timeout de ${config.timeoutMinutes} min a`;
  if (action === "card") return "teria aberto um cartão de moderação para";
  return `teria aplicado timeout de ${config.timeoutMinutes} min (cartão pendente) a`;
}

/** Public replies to the user (Portuguese, short). The purpose goes in italics. */
export const warnings = {
  first: (userId: string, purpose: string) =>
    `<@${userId}>, esta conversa está fora do tema deste canal, que é para: *${purpose}*. Continua noutro sítio, por favor. À próxima há timeout.`,
  second: (userId: string, purpose: string, minutes: number) =>
    `<@${userId}>, segundo aviso: este canal é para *${purpose}*. Ficas em timeout durante ${minutes} min. Se continuar, o caso vai para os moderadores.`,
  pendingCard: (userId: string, minutes: number) =>
    `<@${userId}>, ficas em timeout durante ${minutes} min. O teu caso já está com os moderadores.`,
};
export interface ModerationDeps {
  config: ModerationConfig;
  products: Product[];
  classifier: Classifier;
  strikes: StrikeStore;
  reviews: ReviewStore;
  gateway: PostGateway;
  members: MemberActions;
  guildId: string;
  /** Share it with the review handler: both change the same user's strikes and card. */
  lock?: KeyedLock;
  now?: () => number;
}

export function createModerationService(deps: ModerationDeps) {
  const { config, classifier, strikes, reviews, gateway, members } = deps;
  const purposes = watchedPurposes(deps.products);
  const lock = deps.lock ?? new KeyedLock();
  const now = deps.now ?? Date.now;
  const dryRun = config.dryRun;
  const cardContext: CardContext = { guildId: deps.guildId, moderatorRoleId: config.moderatorRoleId, strikeWindowDays: config.strikeWindowDays };

  async function toLog(content: string): Promise<void> {
    try {
      await gateway.send(config.logChannelId, { content }); // no pings: pingUserIds is empty
    } catch (error) {
      log.error(`Moderação: não consegui escrever no canal de log ${config.logChannelId}.`, error);
    }
  }

  async function reply(message: IncomingMessage, content: string): Promise<void> {
    try {
      await gateway.reply(message.channelId, message.id, { content }); // the mention in the text does not ping
    } catch (error) {
      log.error(`Moderação: não consegui responder à mensagem ${message.id}.`, error);
    }
  }

  /** Returns false (and says so in the log channel) when Discord refuses the timeout. */
  async function timeout(message: IncomingMessage, reason: string): Promise<boolean> {
    try {
      await members.timeout(message.authorId, config.timeoutMinutes * 60_000, reason);
      return true;
    } catch (error) {
      log.error(`Moderação: não consegui aplicar timeout a ${message.authorId}.`, error);
      await toLog(
        `Não consegui aplicar timeout a <@${message.authorId}>. O bot precisa de **Moderar membros**, com o cargo acima do membro. · ${message.url}`,
      );
      return false;
    }
  }

  /** Real escalation (dryRun: false). Runs inside the user's lock. */
  async function escalate(message: IncomingMessage, purpose: string, action: Action, strikeNumber: number, result: Classification): Promise<void> {
    const who = `<@${message.authorId}> em <#${message.channelId}>`;
    const why = `(strike ${strikeNumber}, confiança ${formatConfidence(result.confidence)}): ${result.reason || "sem motivo"} · ${message.url}`;
    const auditReason = `Fora do tema (strike ${strikeNumber}): ${result.reason}`.slice(0, 500);

    if (action === "warned") {
      await reply(message, warnings.first(message.authorId, purpose));
      await toLog(`Avisei ${who} ${why}`);
      return;
    }
    if (action === "timed_out") {
      const ok = await timeout(message, auditReason);
      await reply(message, ok ? warnings.second(message.authorId, purpose, config.timeoutMinutes) : warnings.first(message.authorId, purpose));
      if (ok) await toLog(`Apliquei timeout de ${config.timeoutMinutes} min a ${who} ${why}`);
      return;
    }

    const active = strikes.list(message.authorId, now() - config.strikeWindowDays * DAY_MS);
    const pending = reviews.pending(message.authorId);
    if (pending) {
      if (await timeout(message, auditReason)) await reply(message, warnings.pendingCard(message.authorId, config.timeoutMinutes));
      // Keep the card's history current; a deleted card stays pending and is decided from the next one.
      if (pending.messageId) {
        try {
          await gateway.edit(config.logChannelId, pending.messageId, renderCard(pending, active, cardContext));
        } catch (error) {
          log.error(`Moderação: não consegui actualizar o cartão #${pending.id}.`, error);
        }
      }
      return;
    }

    const reviewId = reviews.create(message.authorId, now());
    try {
      const messageId = await gateway.send(config.logChannelId, renderCard({ id: reviewId, userId: message.authorId }, active, cardContext));
      reviews.setMessage(reviewId, messageId);
      log.info(`Moderação: cartão #${reviewId} aberto para ${message.authorId}.`);
    } catch (error) {
      reviews.remove(reviewId); // the next strike tries again
      log.error(`Moderação: não consegui enviar o cartão para ${message.authorId}.`, error);
    }
  }

  function skip(message: IncomingMessage): Outcome | undefined {
    if (message.authorIsBot) return { kind: "skipped", why: "bot" };
    if (message.authorIsModerator) return { kind: "skipped", why: "moderator" };
    if (message.content.trim().length < config.minMessageLength) return { kind: "skipped", why: "too_short" };
    return undefined;
  }

  return {
    purposeOf(message: Pick<IncomingMessage, "channelId" | "parentChannelId">): string | undefined {
      return purposes.get(message.channelId) ?? (message.parentChannelId ? purposes.get(message.parentChannelId) : undefined);
    },

    async handle(message: IncomingMessage): Promise<Outcome> {
      const purpose = this.purposeOf(message);
      if (purpose === undefined) return { kind: "skipped", why: "not_watched" };
      const skipped = skip(message);
      if (skipped) return skipped;

      // One user at a time: two quick messages must not both get a strike past the cooldown.
      return lock.run(message.authorId, async (): Promise<Outcome> => {
        const latest = strikes.latestAt(message.authorId, dryRun);
        if (latest !== undefined && now() - latest < config.strikeCooldownSeconds * 1000) return { kind: "cooldown" };

        let result: Classification;
        try {
          const context = config.contextMessages > 0 ? await message.loadContext(config.contextMessages) : [];
          result = await classifier.classify({ purpose, context, message: { author: message.authorName, content: message.content } });
        } catch (error) {
          // Fail open: no answer means on topic.
          log.warn(`Moderação: sem classificação para a mensagem ${message.id}, tratada como no tema (${describe(error)}).`);
          return { kind: "error" };
        }

        if (!result.offTopic) return { kind: "on_topic", result };
        if (result.confidence < config.minConfidence) {
          log.info(
            `Moderação: abaixo do limiar em ${message.channelId} (confiança ${formatConfidence(result.confidence)} < ${formatConfidence(config.minConfidence)}): ${result.reason} ${message.url}`,
          );
          return { kind: "below_threshold", result };
        }

        const at = now();
        const strikeId = strikes.add(
          { userId: message.authorId, channelId: message.channelId, messageId: message.id, reason: result.reason, dryRun },
          at,
        );
        const strikeNumber = strikes.count(message.authorId, at - config.strikeWindowDays * DAY_MS, dryRun);

        if (dryRun) {
          // Dry-run strikes never create cards, so "pending card" can only come from real ones.
          const action = escalation(strikeNumber, false);
          const category = result.category ? `, ${result.category}` : "";
          await toLog(
            `[ENSAIO] ${wouldDo(action, config)} <@${message.authorId}> em <#${message.channelId}> ` +
              `(strike ${strikeNumber}, confiança ${formatConfidence(result.confidence)}${category}): ${result.reason || "sem motivo"} · ${message.url}`,
          );
          return { kind: "flagged", result, strikeId, strikeNumber, action };
        }

        const action = escalation(strikeNumber, reviews.pending(message.authorId) !== undefined);
        await escalate(message, purpose, action, strikeNumber, result);
        return { kind: "flagged", result, strikeId, strikeNumber, action };
      });
    },
  };
}

export type ModerationService = ReturnType<typeof createModerationService>;
