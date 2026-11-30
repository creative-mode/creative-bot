import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, migrate, openDatabase, schemaVersion } from "../src/db.ts";

const TABLES = ["deliveries", "github_links", "github_messages", "mod_reviews", "oauth_states", "onboarding", "strikes"];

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

  test("constraints reject invalid values", () => {
    const db = openDatabase(":memory:");
    expect(() => db.run("INSERT INTO deliveries (id, status, received_at) VALUES ('d', 'nope', 1)")).toThrow();
    expect(() => db.run("INSERT INTO mod_reviews (user_id, status, created_at) VALUES ('u', 'nope', 1)")).toThrow();
    db.run("INSERT INTO github_links VALUES ('a', 42, 'x', 1)");
    expect(() => db.run("INSERT INTO github_links VALUES ('b', 42, 'y', 1)")).toThrow();
    db.close();
  });
});
