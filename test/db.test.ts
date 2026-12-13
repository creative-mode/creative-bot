import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeliveryStore } from "../src/github/deliveries.ts";
import { MIGRATIONS, migrate, openDatabase, schemaVersion } from "../src/db.ts";

const TABLES = ["deliveries", "github_discord_effects", "github_links", "github_messages", "mod_reviews", "oauth_states", "onboarding", "strikes"];

function tables(db: Database): string[] {
  return db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
}

describe("db", () => {
  test("creates every table from PLANO.md section 5", () => {
    const db = openDatabase(":memory:");
    expect(tables(db)).toEqual(TABLES);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
    db.close();
  });

  test("migrations are idempotent", () => {
    const db = openDatabase(":memory:");
    db.run("INSERT INTO deliveries (id, status, received_at) VALUES ('d1', 'done', 1)");
    migrate(db);
    migrate(db);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
    expect(db.query("SELECT COUNT(*) AS n FROM deliveries").get()).toEqual({ n: 1 });
    db.close();
  });

  test("creates the parent directory and reopens an existing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "creative-bot-db-"));
    try {
      const path = join(dir, "nested", "bot.sqlite");
      openDatabase(path).close();
      const db = openDatabase(path);
      expect(tables(db)).toEqual(TABLES);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("upgrades a v1 file and rehydrates legacy processing rows only on Redeliver", () => {
    const dir = mkdtempSync(join(tmpdir(), "creative-bot-v1-"));
    try {
      const path = join(dir, "bot.sqlite");
      const old = new Database(path);
      old.run(MIGRATIONS[0]!);
      old.run("PRAGMA user_version = 1");
      old.run("INSERT INTO deliveries VALUES ('pending', 'processing', 1), ('complete', 'done', 2)");
      old.close();

      const db = openDatabase(path);
      try {
        const store = new DeliveryStore(db);
        expect(schemaVersion(db)).toBe(4);
        expect(store.countLegacy()).toBe(1);
        expect(store.next()).toBeNull();
        expect(store.accept("complete", "issues", "{}")).toBe(false);
        expect(store.accept("pending", "issues", "{}")).toBe(true);
        expect(store.countLegacy()).toBe(0);
        expect(store.next()).toEqual({ id: "pending", event: "issues", payload: "{}" });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("v3 migration preserves parked effects and groups legacy PRs, reviews and issues", () => {
    const db = new Database(":memory:");
    try {
      for (const sql of MIGRATIONS.slice(0, 3)) db.run(sql);
      db.run("PRAGMA user_version = 3");
      const insert = db.query("INSERT INTO deliveries (id, status, received_at, event, payload, failed) VALUES (?, 'processing', 1, ?, ?, ?)");
      const body = JSON.stringify({ repository: { full_name: "Org/Repo" }, pull_request: { number: 7 }, issue: { number: 7 } });
      insert.run("old-pr", "pull_request", body, 1);
      insert.run("later-review", "pull_request_review", body.replace("Org/Repo", "org/repo"), 0);
      insert.run("issue", "issues", body, 0);
      db.run(`INSERT INTO github_discord_effects
        (delivery_id, operation, marker, channel_id, state, reason, attempted_at, updated_at)
        VALUES ('old-pr', 'create', 'marker', 'channel', 'indeterminate', 'no_unique_match', 1, 1)`);
      migrate(db);
      const store = new DeliveryStore(db);
      expect(store.next()?.id).toBe("issue");
      store.complete("issue");
      expect(store.next()).toBeNull();
      expect(db.query("SELECT state FROM github_discord_effects").get()).toEqual({ state: "indeterminate" });
      expect(store.accept("old-pr", "issues", body)).toBe(true);
      expect(store.next()?.id).toBe("old-pr");
      store.complete("old-pr");
      expect(store.next()?.id).toBe("later-review");
    } finally {
      db.close();
    }
  });

  test("constraints reject invalid values", () => {
    const db = openDatabase(":memory:");
    expect(() => db.run("INSERT INTO deliveries (id, status, received_at) VALUES ('d', 'nope', 1)")).toThrow();
    expect(() => db.run("INSERT INTO mod_reviews (user_id, status, created_at) VALUES ('u', 'nope', 1)")).toThrow();
    db.run("INSERT INTO github_links VALUES ('a', 42, 'x', 1)");
    expect(() => db.run("INSERT INTO github_links VALUES ('b', 42, 'y', 1)")).toThrow();
    db.close();
  });
});
