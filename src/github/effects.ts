import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { OutgoingMessage, PostGateway } from "../discord/gateway.ts";
import { log } from "../util/log.ts";

type Operation = "create" | "edit" | "reply";

interface Intent {
  state: "attempted" | "confirmed" | "target_missing" | "indeterminate";
  marker: string;
  channel_id: string;
  target_id: string | null;
  remote_id: string | null;
}

/** A single worker owns a database. A recorded attempt is reconciled by reads only. */
export class GithubEffects {
  constructor(private readonly db: Database, private readonly gateway: PostGateway) {}

  get(delivery: string, operation: Operation): Intent | null {
    return this.db.query<Intent, [string, Operation]>(
      "SELECT state, marker, channel_id, target_id, remote_id FROM github_discord_effects WHERE delivery_id = ? AND operation = ?",
    ).get(delivery, operation);
  }

  async apply(delivery: string, operation: Operation, channel: string, message: OutgoingMessage, target?: string): Promise<string | undefined> {
    const finish = (state: Intent["state"], remote: string | null, reason: string | null = null) => {
      this.db.query(`
        UPDATE github_discord_effects SET state = ?, remote_id = ?, reason = ?, updated_at = ?
        WHERE delivery_id = ? AND operation = ?
      `).run(state, remote, reason, Date.now(), delivery, operation);
    };

    const uncertain = (reason: string): never => {
      finish("indeterminate", null, reason);
      log.warn(`GitHub: efeito Discord indeterminado para a entrega ${delivery} (${operation}, ${reason}).`);
      throw new Error("Discord effect indeterminate");
    };

    const prior = this.get(delivery, operation);
    if (prior) {
      if (prior.state === "confirmed") return prior.remote_id!;
      if (prior.state === "target_missing") return undefined;
      let remote: string | undefined;
      try {
        remote = await this.gateway.findEffect?.(prior.channel_id, prior.marker,
          operation === "edit" ? prior.target_id! : undefined);
      } catch {
        return uncertain("history_unavailable");
      }
      if (!remote || (operation === "edit" && remote !== prior.target_id)) return uncertain("no_unique_match");
      finish("confirmed", remote);
      return remote;
    }

    const marker = createHash("sha256").update(JSON.stringify([delivery, operation])).digest("base64url").slice(0, 25);
    const now = Date.now();
    this.db.query(`
      INSERT INTO github_discord_effects (delivery_id, operation, marker, channel_id, target_id, state, attempted_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'attempted', ?, ?)
    `).run(delivery, operation, marker, channel, target ?? null, now, now);

    let remote: string | undefined;
    try {
      if (operation === "reply") {
        remote = await this.gateway.reply(channel, target!, { ...message, content: `${message.content ?? ""}\n[github:${marker}]` }, marker);
      } else {
        const tagged = {
          ...message,
          embeds: message.embeds?.map(embed => ({ ...embed, footer: { ...embed.footer, text: `${embed.footer?.text ?? ""} · github:${marker}` } })),
        };
        if (operation === "create") remote = await this.gateway.send(channel, tagged, marker);
        else if (await this.gateway.edit(channel, target!, tagged)) remote = target!;
      }
    } catch {
      return uncertain("remote_call_failed");
    }
    finish(remote ? "confirmed" : "target_missing", remote ?? null);
    return remote;
  }
}
