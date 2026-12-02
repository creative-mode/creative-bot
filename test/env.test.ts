import { describe, expect, test } from "bun:test";
import { EnvError, loadEnv, moderationEnabled } from "../src/env.ts";

const base = {
  DISCORD_TOKEN: "token",
  DISCORD_CLIENT_ID: "123456789012345678",
  DISCORD_CLIENT_SECRET: "secret",
  PUBLIC_BASE_URL: "https://bot.exemplo.ao/",
  GITHUB_WEBHOOK_SECRET: "whsec",
};

function problems(source: Record<string, string | undefined>): string[] {
  try {
    loadEnv(source);
  } catch (e) {
    if (e instanceof EnvError) return e.problems;
    throw e;
  }
  throw new Error("expected EnvError");
}

describe("loadEnv", () => {
  test("applies defaults and strips the trailing slash", () => {
    const env = loadEnv(base);
    expect(env.publicBaseUrl).toBe("https://bot.exemplo.ao");
    expect(env.port).toBe(3000);
    expect(env.configPath).toBe("config/config.json");
    expect(env.databasePath).toBe("data/bot.sqlite");
    expect(env.classifierModels).toEqual([]);
    expect(moderationEnabled(env)).toBe(false);
  });

  test("lists every missing required variable at once", () => {
    const list = problems({});
    for (const name of ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "PUBLIC_BASE_URL", "GITHUB_WEBHOOK_SECRET"]) {
      expect(list.some((p) => p.startsWith(name))).toBe(true);
    }
  });

  test("treats blank values as missing", () => {
    expect(problems({ ...base, DISCORD_TOKEN: "   " })).toEqual(["DISCORD_TOKEN é obrigatória."]);
  });

  test("rejects invalid URL, port and client id", () => {
    const list = problems({ ...base, PUBLIC_BASE_URL: "ftp://x", PORT: "abc", DISCORD_CLIENT_ID: "app" });
    expect(list).toHaveLength(3);
  });

  test("error messages never contain secret values", () => {
    try {
      loadEnv({ ...base, DISCORD_TOKEN: "super-secret-token", PORT: "-1" });
    } catch (e) {
      expect((e as Error).message).not.toContain("super-secret-token");
      return;
    }
    throw new Error("expected EnvError");
  });

  test("moderation needs the classifier URL, key and model", () => {
    const classifier = { CLASSIFIER_BASE_URL: "https://openrouter.ai/api/v1/", CLASSIFIER_API_KEY: "k", CLASSIFIER_MODEL: " a/b:free , c/d ,," };
    const env = loadEnv({ ...base, ...classifier });
    expect(moderationEnabled(env)).toBe(true);
    expect(env.classifierBaseUrl).toBe("https://openrouter.ai/api/v1");
    expect(env.classifierModels).toEqual(["a/b:free", "c/d"]);
    expect(moderationEnabled(loadEnv({ ...base, ...classifier, CLASSIFIER_API_KEY: "" }))).toBe(false);
    expect(moderationEnabled(loadEnv({ ...base, ...classifier, CLASSIFIER_MODEL: " , " }))).toBe(false);
    expect(problems({ ...base, CLASSIFIER_BASE_URL: "openrouter.ai" })).toHaveLength(1);
  });
});
