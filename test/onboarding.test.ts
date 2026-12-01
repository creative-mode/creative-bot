import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { ComponentType } from "discord.js";
import { loadConfig, type Config, type Product } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import { createOnboardingFlow, customId, messages, parseCustomId, renderPanel, type OnboardingFlow } from "../src/onboarding/panel.ts";
import { OnboardingStore } from "../src/onboarding/store.ts";

const ANA = "300000000000000001";
const RUI = "300000000000000002";

let config: Config;
let products: Product[];
let db: Database;
let store: OnboardingStore;
let flow: OnboardingFlow;

beforeEach(async () => {
  config = await loadConfig("config/config.example.json");
  const second: Product = { ...config.products[0]!, id: "produto-y", name: "Produto Y", roleId: "100000000000000099", repos: [], watchedChannels: [] };
  products = [config.products[0]!, second];
  db = openDatabase(":memory:");
  store = new OnboardingStore(db);
  flow = createOnboardingFlow(store, config.onboarding, products);
});

function selectMenu(panel: ReturnType<typeof renderPanel>) {
  const menu = panel.components[0]!.components[0]!;
  if (menu.type !== ComponentType.StringSelect) throw new Error("expected a select menu");
  return menu;
}

describe("onboarding", () => {
  test("customId carries the owner and is parsed strictly", () => {
    expect(customId("select", ANA)).toBe(`onb:select:${ANA}`);
    expect(parseCustomId(`onb:accept:${ANA}`)).toEqual({ action: "accept", userId: ANA });
    expect(parseCustomId("onb:delete:123")).toBeUndefined();
    expect(parseCustomId(`outro:select:${ANA}`)).toBeUndefined();
  });

  test("panel mentions the member and has the rules, the product menu and the button", () => {
    const panel = flow.joined(ANA);
    expect(panel.content).toContain(`<@${ANA}>`);
    expect(panel.embeds[0]!.description).toBe(config.onboarding.rules.map((r, i) => `${i + 1}. ${r}`).join("\n"));
    const menu = selectMenu(panel);
    expect(menu.custom_id).toBe(`onb:select:${ANA}`);
    expect(menu.max_values).toBe(2);
    expect(menu.options.map((o) => [o.value, o.default])).toEqual([
      ["produto-x", false],
      ["produto-y", false],
    ]);
    const button = panel.components[1]!.components[0]!;
    expect(button).toMatchObject({ type: ComponentType.Button, custom_id: `onb:accept:${ANA}`, label: "Aceito as regras" });
    expect(store.get(ANA)).toEqual({ selected: [], status: "pending" });
  });

  test("selecting saves the choice and marks it in the panel; unknown values are dropped", () => {
    flow.joined(ANA);
    const decision = flow.select(ANA, ANA, ["produto-y", "inventado"]);
    expect(decision.kind).toBe("update");
    if (decision.kind !== "update") return;
    expect(selectMenu(decision.panel).options.map((o) => o.default)).toEqual([false, true]);
    expect(store.get(ANA)!.selected).toEqual(["produto-y"]);
  });

  test("only the owner can use the panel", () => {
    flow.joined(ANA);
    expect(flow.select(ANA, RUI, ["produto-x"])).toEqual({ kind: "ephemeral", content: messages.notOwner });
    expect(flow.accept(ANA, RUI)).toEqual({ kind: "ephemeral", content: messages.notOwner });
    expect(store.get(ANA)!.selected).toEqual([]);
  });

  test("accepting needs at least one product", () => {
    flow.joined(ANA);
    expect(flow.accept(ANA, ANA)).toEqual({ kind: "ephemeral", content: messages.noProduct });
  });

  test("accepting gives the product and member roles, removes «Novo» and ends the panel", () => {
    flow.joined(ANA);
    flow.select(ANA, ANA, ["produto-x", "produto-y"]);
    const decision = flow.accept(ANA, ANA);
    expect(decision.kind).toBe("complete");
    if (decision.kind !== "complete") return;
    expect(decision.addRoleIds).toEqual([products[0]!.roleId, products[1]!.roleId, config.onboarding.memberRoleId]);
    expect(decision.removeRoleIds).toEqual([config.onboarding.newMemberRoleId]);
    expect(decision.panel.components).toEqual([]);
    expect(decision.panel.content).toContain("**Produto X**, **Produto Y**");

    flow.completed(ANA);
    expect(store.get(ANA)!.status).toBe("completed");
    expect(flow.accept(ANA, ANA)).toEqual({ kind: "ephemeral", content: messages.alreadyDone });
    expect(flow.select(ANA, ANA, [])).toEqual({ kind: "ephemeral", content: messages.alreadyDone });
  });

  test("state survives a restart and a member who comes back starts again", () => {
    flow.joined(ANA);
    flow.select(ANA, ANA, ["produto-x"]);
    const restarted = createOnboardingFlow(new OnboardingStore(db), config.onboarding, products);
    expect(restarted.accept(ANA, ANA).kind).toBe("complete");
    restarted.completed(ANA);

    restarted.joined(ANA);
    expect(store.get(ANA)).toEqual({ selected: [], status: "pending" });
  });

  test("panels from unknown members are refused", () => {
    expect(flow.accept(RUI, RUI)).toEqual({ kind: "ephemeral", content: messages.unknown });
  });
});
