// Off-topic moderation (PLANO.md, section 6.2). Receives plain message facts (the discord.js glue is in
// ./discord.ts), decides whether to classify, and records the result.
//
// Only dry-run exists for now (issue #13): the bot writes to the log channel what it would have done,
// stores the strike with dry_run = 1, and never replies, times out or creates review cards. The real
// actions come with issue #14.

import type { ModerationConfig, Product } from "../config.ts";
import type { PostGateway } from "../discord/gateway.ts";
import { KeyedLock } from "../util/keyedLock.ts";
import { log } from "../util/log.ts";
import { describe, type ChatLine, type Classification, type Classifier } from "./classifier.ts";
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
  | { kind: "flagged"; result: Classification; strikeId: number; strikeNumber: number };

/** Channel id → purpose, for every watched channel of every product. */
export function watchedPurposes(products: Product[]): Map<string, string> {
  return new Map(products.flatMap((p) => p.watchedChannels.map((w) => [w.channelId, w.purpose] as const)));
}

/** "0,91" */
export function formatConfidence(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

/** What the real moderation would do for the n-th active strike (PLANO.md, escalation table). */
export function wouldDo(strikeNumber: number, config: ModerationConfig): string {
  if (strikeNumber <= 1) return "teria avisado";
  if (strikeNumber === 2) return `teria aplicado timeout de ${config.timeoutMinutes} min a`;
  return "teria aberto um cartão de moderação para";
}

export interface ModerationDeps {
  config: ModerationConfig;
  products: Product[];
  classifier: Classifier;
  strikes: StrikeStore;
  gateway: PostGateway;
  lock?: KeyedLock;
  now?: () => number;
}

export function createModerationService(deps: ModerationDeps) {
  const { config, classifier, strikes, gateway } = deps;
  const purposes = watchedPurposes(deps.products);
  const lock = deps.lock ?? new KeyedLock();
  const now = deps.now ?? Date.now;
  const dryRun = true; // until issue #14; see the warning at startup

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
        const strikeNumber = strikes.count(message.authorId, at - config.strikeWindowDays * 24 * 60 * 60 * 1000, dryRun);
        const category = result.category ? `, ${result.category}` : "";
        const content =
          `[ENSAIO] ${wouldDo(strikeNumber, config)} <@${message.authorId}> em <#${message.channelId}> ` +
          `(strike ${strikeNumber}, confiança ${formatConfidence(result.confidence)}${category}): ${result.reason || "sem motivo"} · ${message.url}`;
        try {
          await gateway.send(config.logChannelId, { content }); // no pings: pingUserIds is empty
        } catch (error) {
          log.error(`Moderação: não consegui escrever no canal de log ${config.logChannelId}.`, error);
        }
        return { kind: "flagged", result, strikeId, strikeNumber };
      });
    },
  };
}

export type ModerationService = ReturnType<typeof createModerationService>;
