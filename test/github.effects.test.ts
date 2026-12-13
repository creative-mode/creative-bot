import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import type { OutgoingMessage, PostGateway } from "../src/discord/gateway.ts";
import { DeliveryStore } from "../src/github/deliveries.ts";
import { GithubEffects } from "../src/github/effects.ts";
import { createGithubHandler } from "../src/github/handlers.ts";
import { createGithubWebhook, WEBHOOK_PATH } from "../src/github/routes.ts";
import { sign } from "../src/github/signature.ts";
import { startServer } from "../src/server.ts";
import { GithubMessageStore } from "../src/github/messages.ts";

const WINDOW = 3 * 60 * 1000; // Simulated only.
const config = await loadConfig("config/config.example.json");
const payload = await Bun.file("test/fixtures/github/pull_request.opened.json").json();
const event = { name: "pull_request", deliveryId: "test-delivery", product: config.products[0]!, payload } as const;

class FakeDiscord implements PostGateway {
  posts = 0;
  edits = 0;
  lookups = 0;
  unavailable = false;
  messages: { id: string; nonce?: string; at: number; content?: string; footer?: string }[] = [];

  async send(_channel: string, message: OutgoingMessage, nonce?: string) {
    this.posts++;
    const old = this.messages.find(item => nonce && item.nonce === nonce && Date.now() - item.at < WINDOW);
    if (old) return old.id;
    const id = String(this.messages.length + 1);
    this.messages.push({ id, nonce, at: Date.now(), content: message.content, footer: message.embeds?.[0]?.footer?.text });
    return id;
  }

  async reply(channel: string, _target: string, message: OutgoingMessage, nonce?: string) {
    return this.send(channel, message, nonce);
  }

  async edit(_channel: string, target: string, message: OutgoingMessage) {
    this.edits++;
    const stored = this.messages.find(item => item.id === target);
    if (!stored) return false;
    stored.footer = message.embeds?.[0]?.footer?.text;
    return true;
  }

  async findEffect(_channel: string, marker: string, target?: string) {
    this.lookups++;
    if (this.unavailable) throw new Error("simulated permission error");
    const found = this.messages.filter(item => (!target || item.id === target) &&
      (item.footer?.endsWith(` · github:${marker}`) || item.content?.endsWith(`\n[github:${marker}]`)));
    return found.length === 1 ? found[0]!.id : undefined;
  }
}

test.each([
  { elapsed: 1000, evidence: "present" },
  { elapsed: WINDOW + 1, evidence: "present" },
  { elapsed: WINDOW + 1, evidence: "empty" },
  { elapsed: 1000, evidence: "unavailable" },
  { elapsed: 1000, evidence: "ambiguous" },
])("reconciles a POST accepted before SQLite confirmation ($evidence, $elapsed ms)", async ({ elapsed, evidence }) => {
  const dir = mkdtempSync(join(tmpdir(), "github-effects-"));
  const path = join(dir, "bot.sqlite");
  let db = openDatabase(path);
  const clock = spyOn(Date, "now").mockReturnValue(10000);
  const gateway = new FakeDiscord();
  const handler = () => createGithubHandler({
    gateway, effects: new GithubEffects(db, gateway), messages: new GithubMessageStore(db),
    links: { discordIdFor: () => undefined },
  });
  try {
    new DeliveryStore(db).accept(event.deliveryId, event.name, JSON.stringify(payload));
    db.run(`CREATE TEMP TRIGGER fail_confirmation BEFORE UPDATE ON github_discord_effects
      WHEN NEW.state = 'confirmed' BEGIN SELECT RAISE(ABORT, 'commit interrupted'); END`);
    await expect(handler()(event)).rejects.toThrow("commit interrupted");
    expect(gateway.posts).toBe(1);
    expect(new GithubEffects(db, gateway).get(event.deliveryId, "create")?.state).toBe("attempted");

    clock.mockReturnValue(10000 + elapsed);
    if (evidence === "empty") gateway.messages = [];
    if (evidence === "unavailable") gateway.unavailable = true;
    if (evidence === "ambiguous") gateway.messages.push({ ...gateway.messages[0]!, id: "duplicate" });
    db.close();
    db = openDatabase(path);
    if (evidence === "present") {
      await handler()(event);
      await handler()(event);
      expect(new GithubEffects(db, gateway).get(event.deliveryId, "create")).toMatchObject({ state: "confirmed", remote_id: "1" });
      expect(gateway.edits).toBe(0);
    } else {
      await expect(handler()(event)).rejects.toThrow("indeterminate");
      const reason = evidence === "unavailable" ? "history_unavailable" : "no_unique_match";
      expect(db.query("SELECT state, remote_id, reason FROM github_discord_effects").get()).toEqual({
        state: "indeterminate", remote_id: null, reason,
      });
    }
    expect(gateway.posts).toBe(1);
  } finally {
    clock.mockRestore();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit and reply reconcile independently after their confirmation writes fail", async () => {
  const db = openDatabase(":memory:");
  const gateway = new FakeDiscord();
  const effects = new GithubEffects(db, gateway);
  try {
    const parent = await gateway.send("channel", {});
    new DeliveryStore(db).accept("review", "pull_request", "{}");
    for (const operation of ["edit", "reply"] as const) {
      const message = operation === "edit" ? { embeds: [{ title: "change" }] } : { content: "review" };
      db.run(`CREATE TEMP TRIGGER fail_confirmation BEFORE UPDATE ON github_discord_effects
        WHEN NEW.state = 'confirmed' BEGIN SELECT RAISE(ABORT, 'commit interrupted'); END`);
      await expect(effects.apply("review", operation, "channel", message, parent)).rejects.toThrow("commit interrupted");
      db.run("DROP TRIGGER fail_confirmation");
      expect(await effects.apply("review", operation, "changed-channel", message, "changed-target"))
        .toBe(operation === "edit" ? parent : "2");
      expect(effects.get("review", operation)).toMatchObject({ state: "confirmed", channel_id: "channel", target_id: parent });
    }
    expect(gateway.edits).toBe(1);
    expect(gateway.posts).toBe(2); // Initial parent plus one reply.
    expect(effects.get("review", "edit")?.marker).not.toBe(effects.get("review", "reply")?.marker);
  } finally {
    db.close();
  }
});

test("an indeterminate POST blocks only its PR until positive Redeliver reconciliation", async () => {
  const db = openDatabase(":memory:");
  try {
    const gateway = new FakeDiscord();
    const deliveries = new DeliveryStore(db);
    const effects = new GithubEffects(db, gateway);
    deliveries.accept(event.deliveryId, event.name, JSON.stringify(payload));
    db.run(`CREATE TEMP TRIGGER fail_confirmation BEFORE UPDATE ON github_discord_effects
      WHEN NEW.state = 'confirmed' BEGIN SELECT RAISE(ABORT, 'commit interrupted'); END`);
    await expect(effects.apply(event.deliveryId, "create", "channel", { embeds: [{ title: "PR" }] }))
      .rejects.toThrow("commit interrupted");
    db.run("DROP TRIGGER fail_confirmation");
    gateway.unavailable = true;
    const reopened = { ...payload, action: "reopened" };
    deliveries.accept("same-pr", event.name, JSON.stringify(reopened));
    const other = { ...payload, pull_request: { ...payload.pull_request, number: payload.pull_request.number + 1 } };
    deliveries.accept("another-pr", event.name, JSON.stringify(other));
    const webhook = createGithubWebhook({
      config, secret: "synthetic", deliveries,
      handle: createGithubHandler({
        gateway, effects, messages: new GithubMessageStore(db), links: { discordIdFor: () => undefined },
      }),
    });
    webhook.start();
    await webhook.idle();
    expect(effects.get(event.deliveryId, "create")?.state).toBe("indeterminate");
    expect(deliveries.status(event.deliveryId)).toBe("processing");
    expect(deliveries.status("same-pr")).toBe("processing");
    expect(deliveries.status("another-pr")).toBe("done");
    expect(gateway.posts).toBe(2);
    webhook.start();
    await webhook.idle();
    expect(gateway.posts).toBe(2);
    expect(gateway.edits).toBe(0);
    expect(gateway.lookups).toBe(1);

    gateway.unavailable = false;
    const server = startServer({ port: 0, routes: webhook.routes, health: () => ({ discord: "ready" }) });
    try {
      const body = JSON.stringify(payload);
      const response = await fetch(new URL(WEBHOOK_PATH, server.url), {
        method: "POST", body, headers: {
          "x-hub-signature-256": sign("synthetic", body),
          "x-github-event": event.name,
          "x-github-delivery": event.deliveryId,
        },
      });
      expect(response.status).toBe(202);
      expect(await response.text()).toBe("Accepted");
      await webhook.idle();
    } finally {
      await server.stop(true);
    }
    expect(gateway.lookups).toBe(2);
    expect(deliveries.status(event.deliveryId)).toBe("done");
    expect(deliveries.status("same-pr")).toBe("done");
    expect(gateway.edits).toBe(1);
    expect(gateway.posts).toBe(3); // Two PR roots and the reopened reply.
    expect(gateway.messages.filter(message => message.footer)).toHaveLength(2);
  } finally {
    db.close();
  }
});
