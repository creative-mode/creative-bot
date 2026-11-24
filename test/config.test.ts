import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig, MAX_PRODUCTS, parseConfig, productByRepo } from "../src/config.ts";

const EXAMPLE = "config/config.example.json";

async function example(): Promise<any> {
  return JSON.parse(await Bun.file(EXAMPLE).text());
}

function problems(raw: unknown): string[] {
  try {
    parseConfig(raw);
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
  throw new Error("expected ConfigError");
}

describe("config", () => {
  test("the example config is valid", async () => {
    const config = await loadConfig(EXAMPLE);
    expect(config.products).toHaveLength(1);
    expect(config.moderation.dryRun).toBe(true);
  });

  test("dryRun defaults to true and tuning knobs have defaults", async () => {
    const raw = await example();
    raw.moderation = { logChannelId: raw.moderation.logChannelId, moderatorRoleId: raw.moderation.moderatorRoleId };
    const config = parseConfig(raw);
    expect(config.moderation.dryRun).toBe(true);
    expect(config.moderation.timeoutMinutes).toBe(10);
    expect(config.moderation.minConfidence).toBe(0.8);
  });

  test("repos are lowercased and routed case-insensitively", async () => {
    const raw = await example();
    raw.products[0].repos = ["Creative-Mode/Produto-X"];
    const config = parseConfig(raw);
    expect(config.products[0]!.repos).toEqual(["creative-mode/produto-x"]);
    expect(productByRepo(config, "CREATIVE-MODE/produto-x")?.id).toBe("produto-x");
    expect(productByRepo(config, "creative-mode/outro")).toBeUndefined();
  });

  test("reports problems with their path", async () => {
    const raw = await example();
    raw.guildId = 123;
    raw.products[0].roleId = "abc";
    raw.moderation.minConfidence = 2;
    delete raw.onboarding.welcomeChannelId;
    const list = problems(raw);
    expect(list).toHaveLength(4);
    expect(list.some((p) => p.startsWith("guildId:"))).toBe(true);
    expect(list.some((p) => p.startsWith("products[0].roleId:"))).toBe(true);
    expect(list.some((p) => p.startsWith("moderation.minConfidence:"))).toBe(true);
    expect(list.some((p) => p.startsWith("onboarding.welcomeChannelId:"))).toBe(true);
  });

  test("rejects duplicated product ids, repos and watched channels", async () => {
    const raw = await example();
    raw.products.push(structuredClone(raw.products[0]));
    const list = problems(raw);
    expect(list.some((p) => p.includes("products[1].id") && p.includes("repetido"))).toBe(true);
    expect(list.some((p) => p.includes("products[1].repos[0]"))).toBe(true);
    expect(list.some((p) => p.includes("products[1].watchedChannels[0].channelId"))).toBe(true);
  });

  test(`allows at most ${MAX_PRODUCTS} products`, async () => {
    const raw = await example();
    const template = raw.products[0];
    raw.products = Array.from({ length: MAX_PRODUCTS + 1 }, (_, i) => ({
      ...template,
      id: `p${i}`,
      repos: [`org/repo-${i}`],
      watchedChannels: [],
    }));
    expect(problems(raw)).toEqual([`products: tem no máximo ${MAX_PRODUCTS} produtos (limite do menu do Discord).`]);
  });

  test("missing file and invalid JSON give clear errors", async () => {
    await expect(loadConfig("config/nao-existe.json")).rejects.toThrow(/não existe/);
    const tmp = `${process.env.TMPDIR ?? "/tmp"}/creative-bot-invalid-${crypto.randomUUID()}.json`;
    await Bun.write(tmp, "{ invalid");
    try {
      await expect(loadConfig(tmp)).rejects.toThrow(/JSON inválido/);
    } finally {
      await Bun.file(tmp).delete();
    }
  });
});
