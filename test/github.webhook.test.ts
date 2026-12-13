import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Server } from "bun";
import { loadConfig, type Config } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import { DELIVERY_RETENTION_MS, DeliveryStore } from "../src/github/deliveries.ts";
import { createGithubWebhook, WEBHOOK_PATH, type GithubEvent, type GithubWebhook } from "../src/github/routes.ts";
import { sign, verifySignature } from "../src/github/signature.ts";
import { startServer } from "../src/server.ts";

const SECRET = "segredo-de-teste";
const PR_OPENED = await Bun.file("test/fixtures/github/pull_request.opened.json").text();

describe("signature", () => {
  test("accepts the HMAC of the exact body and rejects anything else", () => {
    const header = sign(SECRET, PR_OPENED);
    expect(header).toStartWith("sha256=");
    expect(verifySignature(SECRET, PR_OPENED, header)).toBe(true);
    expect(verifySignature("outro-segredo", PR_OPENED, header)).toBe(false);
    expect(verifySignature(SECRET, PR_OPENED + " ", header)).toBe(false);
    expect(verifySignature(SECRET, PR_OPENED, null)).toBe(false);
    expect(verifySignature(SECRET, PR_OPENED, "sha256=abc")).toBe(false);
    expect(verifySignature(SECRET, PR_OPENED, header.replace("sha256=", "sha1="))).toBe(false);
  });
});

describe("DeliveryStore", () => {
  test("keeps unfinished work and purges successful IDs after 7 days", () => {
    const store = new DeliveryStore(openDatabase(":memory:"));
    expect(store.accept("a", "issues", "{}", 0)).toBe(true);
    expect(store.accept("a", "issues", "{}", 0)).toBe(false);
    store.fail("a");
    expect(store.accept("a", "issues", "{}", 0)).toBe(true);
    store.complete("a", 0);
    expect(store.status("a")).toBe("done");

    expect(store.accept("b", "issues", "{}", 0)).toBe(true);
    expect(store.purge(DELIVERY_RETENTION_MS + 1)).toBe(1);
    expect(store.status("a")).toBeUndefined();
    expect(store.status("b")).toBe("processing");
  });
});

describe("POST /webhooks/github", () => {
  let config: Config;
  let db: Database;
  let deliveries: DeliveryStore;
  let server: Server<undefined>;
  let webhook: GithubWebhook;
  let received: GithubEvent[];
  let failNext: boolean;

  beforeEach(async () => {
    config = await loadConfig("config/config.example.json");
    db = openDatabase(":memory:");
    deliveries = new DeliveryStore(db);
    received = [];
    failNext = false;
    webhook = createGithubWebhook({
      secret: SECRET,
      config,
      deliveries,
      handle: async (event) => {
        if (failNext) {
          failNext = false;
          throw new Error("Discord indisponível");
        }
        received.push(event);
      },
    });
    webhook.start();
    server = startServer({ port: 0, health: () => ({ discord: "ready" }), routes: webhook.routes });
  });

  afterEach(async () => {
    await server.stop(true);
    await webhook.idle();
    db.close();
  });

  function send(
    body: string,
    { event = "pull_request", delivery = "d-1", signature = sign(SECRET, body) }: { event?: string; delivery?: string; signature?: string | null } = {},
  ) {
    const headers: Record<string, string> = { "content-type": "application/json", "x-github-event": event, "x-github-delivery": delivery };
    if (signature !== null) headers["x-hub-signature-256"] = signature;
    return fetch(new URL(WEBHOOK_PATH, server.url), { method: "POST", headers, body });
  }

  test("invalid or missing signature gets 401 and nothing is processed", async () => {
    expect((await send(PR_OPENED, { signature: sign("errado", PR_OPENED) })).status).toBe(401);
    expect((await send(PR_OPENED, { signature: null })).status).toBe(401);
    await webhook.idle();
    expect(received).toHaveLength(0);
    expect(deliveries.status("d-1")).toBeUndefined();
  });

  test("valid delivery gets 202 and reaches the handler with its product", async () => {
    const res = await send(PR_OPENED);
    expect(res.status).toBe(202);
    await webhook.idle();
    expect(received).toHaveLength(1);
    expect(received[0]!.name).toBe("pull_request");
    expect(received[0]!.product.id).toBe("produto-x");
    expect(received[0]!.payload.action).toBe("opened");
    expect(deliveries.status("d-1")).toBe("done");
  });

  test("persistence failure returns 503 and leaves the delivery available for Redeliver", async () => {
    db.run("CREATE TRIGGER reject_delivery BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT, 'test'); END");
    expect((await send(PR_OPENED)).status).toBe(503);
    expect(deliveries.status("d-1")).toBeUndefined();
    expect(received).toHaveLength(0);
    db.run("DROP TRIGGER reject_delivery");
    expect((await send(PR_OPENED)).status).toBe(202);
    await webhook.idle();
    expect(received).toHaveLength(1);
  });

  test("repeated delivery is processed only once", async () => {
    await send(PR_OPENED);
    await send(PR_OPENED);
    await webhook.idle();
    await send(PR_OPENED);
    await webhook.idle();
    expect(received).toHaveLength(1);
  });

  test("a failed delivery is processed again on Redeliver", async () => {
    failNext = true;
    expect((await send(PR_OPENED)).status).toBe(202);
    await webhook.idle();
    expect(received).toHaveLength(0);
    expect(deliveries.status("d-1")).toBe("processing");

    await send(PR_OPENED); // GitHub's Redeliver reuses the delivery ID
    await webhook.idle();
    expect(received).toHaveLength(1);
    expect(deliveries.status("d-1")).toBe("done");
  });

  test("routes repositories case-insensitively and ignores unmapped ones", async () => {
    const upper = PR_OPENED.replaceAll("creative-mode/produto-x", "Creative-Mode/Produto-X");
    await send(upper, { delivery: "d-upper" });
    const other = PR_OPENED.replaceAll("creative-mode/produto-x", "creative-mode/outro");
    expect((await send(other, { delivery: "d-other" })).status).toBe(202);
    await webhook.idle();
    expect(received.map((e) => e.deliveryId)).toEqual(["d-upper"]);
    expect(deliveries.status("d-other")).toBeUndefined();
  });

  test("ping, unhandled events, missing delivery ID and invalid JSON", async () => {
    expect((await send(JSON.stringify({ zen: "Keep it simple." }), { event: "ping" })).status).toBe(200);
    expect((await send(PR_OPENED, { event: "push", delivery: "d-push" })).status).toBe(202);
    expect((await send(PR_OPENED, { delivery: "" })).status).toBe(400);
    expect((await send("{ invalid", { delivery: "d-bad" })).status).toBe(400);
    expect((await send("[]", { delivery: "d-array" })).status).toBe(400);
    await webhook.idle();
    expect(received).toHaveLength(0);
  });
});
