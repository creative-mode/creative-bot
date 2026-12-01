// oauth_states: the `state` of /vincular. Random, single use, valid for 10 minutes (PLANO.md, section 6.4).

import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";

export const STATE_TTL_MS = 10 * 60 * 1000;

export class OAuthStates {
  constructor(private readonly db: Database) {}

  /** Creates a state for this Discord member. */
  create(discordId: string, now = Date.now()): string {
    const state = randomBytes(32).toString("base64url");
    this.db.query("INSERT INTO oauth_states (state, discord_id, expires_at) VALUES (?, ?, ?)").run(state, discordId, now + STATE_TTL_MS);
    return state;
  }

  /** True if the state exists and has not expired. Does not use it up. */
  isValid(state: string, now = Date.now()): boolean {
    const row = this.db.query<{ expires_at: number }, [string]>("SELECT expires_at FROM oauth_states WHERE state = ?").get(state);
    return row !== null && row.expires_at > now;
  }

  /** Uses up the state: it is deleted whatever happens. Returns its Discord ID, or undefined if unknown, used or expired. */
  consume(state: string, now = Date.now()): string | undefined {
    const row = this.db
      .query<{ discord_id: string; expires_at: number }, [string]>("DELETE FROM oauth_states WHERE state = ? RETURNING discord_id, expires_at")
      .get(state);
    return row && row.expires_at > now ? row.discord_id : undefined;
  }

  /** Deletes expired states. Returns how many. */
  purge(now = Date.now()): number {
    return this.db.query("DELETE FROM oauth_states WHERE expires_at <= ?").run(now).changes;
  }
}
