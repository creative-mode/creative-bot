// github_messages: the Discord message that represents each PR/issue, so later events edit it.

import type { Database } from "bun:sqlite";

export interface StoredMessage {
  channelId: string;
  messageId: string;
}

export class GithubMessageStore {
  constructor(private readonly db: Database) {}

  get(key: string): StoredMessage | undefined {
    return (
      this.db
        .query<StoredMessage, [string]>("SELECT channel_id AS channelId, message_id AS messageId FROM github_messages WHERE key = ?")
        .get(key) ?? undefined
    );
  }

  set(key: string, message: StoredMessage, now = Date.now()): void {
    this.db
      .query(
        `INSERT INTO github_messages (key, channel_id, message_id, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET channel_id = excluded.channel_id, message_id = excluded.message_id, updated_at = excluded.updated_at`,
      )
      .run(key, message.channelId, message.messageId, now);
  }

  touch(key: string, now = Date.now()): void {
    this.db.query("UPDATE github_messages SET updated_at = ? WHERE key = ?").run(now, key);
  }
}
