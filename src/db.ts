// bun:sqlite + idempotent migrations (PLANO.md, section 5). Timestamps are Unix epoch milliseconds.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { deliveryEntityKey } from "./github/entityKey.ts";

/**
 * Ordered migrations. Never edit or reorder an applied one: append a new entry instead.
 * Each runs inside a transaction and bumps PRAGMA user_version, so re-running is a no-op.
 */
export const MIGRATIONS: readonly string[] = [
  // 1: initial schema
  `
  CREATE TABLE IF NOT EXISTS github_messages (
    key         TEXT PRIMARY KEY,          -- "owner/repo#pr#123" | "owner/repo#issue#45"
    channel_id  TEXT NOT NULL,
    message_id  TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS deliveries (
    id           TEXT PRIMARY KEY,         -- x-github-delivery
    status       TEXT NOT NULL CHECK (status IN ('processing', 'done')),
    received_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS deliveries_received_at ON deliveries (received_at);

  CREATE TABLE IF NOT EXISTS strikes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT NOT NULL,
    channel_id  TEXT NOT NULL,
    message_id  TEXT NOT NULL,
    reason      TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    dry_run     INTEGER NOT NULL DEFAULT 0 CHECK (dry_run IN (0, 1))
  );
  CREATE INDEX IF NOT EXISTS strikes_user_created ON strikes (user_id, created_at);

  CREATE TABLE IF NOT EXISTS mod_reviews (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('pending', 'banned', 'timeout', 'dismissed')),
    message_id  TEXT,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mod_reviews_user_status ON mod_reviews (user_id, status);

  CREATE TABLE IF NOT EXISTS onboarding (
    user_id            TEXT PRIMARY KEY,
    selected_products  TEXT NOT NULL DEFAULT '[]',   -- JSON array of product ids
    status             TEXT NOT NULL CHECK (status IN ('pending', 'completed'))
  );

  CREATE TABLE IF NOT EXISTS github_links (
    discord_id    TEXT PRIMARY KEY,
    github_id     INTEGER NOT NULL UNIQUE,
    github_login  TEXT NOT NULL,
    linked_at     INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS oauth_states (
    state       TEXT PRIMARY KEY,
    discord_id  TEXT NOT NULL,
    expires_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS oauth_states_expires_at ON oauth_states (expires_at);
  `,
  // 2: persist accepted webhook deliveries and keep failed work available for Redeliver.
  `
  ALTER TABLE deliveries ADD COLUMN event TEXT;
  ALTER TABLE deliveries ADD COLUMN payload TEXT;
  ALTER TABLE deliveries ADD COLUMN failed INTEGER NOT NULL DEFAULT 0 CHECK (failed IN (0, 1));
  CREATE INDEX deliveries_pending ON deliveries (failed) WHERE status = 'processing' AND payload IS NOT NULL;
  `,
  // 3: journal each Discord effect independently of the delivery payload.
  `
  CREATE TABLE github_discord_effects (
    delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
    operation TEXT NOT NULL CHECK (operation IN ('create', 'edit', 'reply')),
    marker TEXT NOT NULL UNIQUE,
    channel_id TEXT NOT NULL,
    target_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('attempted', 'confirmed', 'target_missing', 'indeterminate')),
    remote_id TEXT,
    reason TEXT,
    attempted_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (delivery_id, operation)
  );
  `,
  // 4: backfill ordering keys for queued deliveries that still have a payload.
  `
  ALTER TABLE deliveries ADD COLUMN entity_key TEXT;
  CREATE INDEX deliveries_processing_entity ON deliveries (entity_key) WHERE status = 'processing';
  `,
];

export function schemaVersion(db: Database): number {
  return db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
}

export function migrate(db: Database): void {
  const current = schemaVersion(db);
  for (let version = current + 1; version <= MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version - 1]!;
    db.transaction(() => {
      db.run(sql);
      if (version === 4) {
        const queued = db.query<{ id: string; event: string; payload: string }, []>(
          "SELECT id, event, payload FROM deliveries WHERE status = 'processing' AND payload IS NOT NULL",
        );
        const setKey = db.query("UPDATE deliveries SET entity_key = ? WHERE id = ?");
        for (const { id, event, payload } of queued.iterate()) {
          setKey.run(deliveryEntityKey(event, payload), id);
        }
      }
      db.run(`PRAGMA user_version = ${version}`);
    })();
  }
}

/** Opens (creating the parent directory if needed), configures and migrates the database. */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = FULL");
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}
