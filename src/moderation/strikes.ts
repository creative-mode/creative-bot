// strikes: one row per message flagged off topic. Dry-run strikes (dry_run = 1) never count for
// escalation, but they do drive the cooldown in dry-run mode, so the rehearsal behaves like the real thing.

import type { Database } from "bun:sqlite";

export interface NewStrike {
  userId: string;
  channelId: string;
  messageId: string;
  reason: string;
  dryRun: boolean;
}

export class StrikeStore {
  constructor(private readonly db: Database) {}

  add(strike: NewStrike, now = Date.now()): number {
    const row = this.db
      .query<{ id: number }, [string, string, string, string, number, number]>(
        `INSERT INTO strikes (user_id, channel_id, message_id, reason, created_at, dry_run)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .get(strike.userId, strike.channelId, strike.messageId, strike.reason, now, strike.dryRun ? 1 : 0);
    return row!.id;
  }

  /** When the user's latest strike of this kind (dry-run or real) was created, if any. */
  latestAt(userId: string, dryRun: boolean): number | undefined {
    const row = this.db
      .query<{ at: number | null }, [string, number]>("SELECT MAX(created_at) AS at FROM strikes WHERE user_id = ? AND dry_run = ?")
      .get(userId, dryRun ? 1 : 0);
    return row?.at ?? undefined;
  }

  /** Strikes since `since` (ms). Dry-run strikes are excluded unless asked for. */
  count(userId: string, since: number, dryRun = false): number {
    const row = this.db
      .query<{ n: number }, [string, number, number]>("SELECT COUNT(*) AS n FROM strikes WHERE user_id = ? AND created_at >= ? AND dry_run = ?")
      .get(userId, since, dryRun ? 1 : 0);
    return row?.n ?? 0;
  }
}
