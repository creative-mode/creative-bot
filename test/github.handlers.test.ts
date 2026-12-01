import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { loadConfig, type Product } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import type { OutgoingMessage, PostGateway } from "../src/discord/gateway.ts";
import { createGithubHandler, messageKey } from "../src/github/handlers.ts";
import { GithubMessageStore } from "../src/github/messages.ts";
import type { GithubEventHandler, GithubEventName } from "../src/github/routes.ts";
import { GithubLinks } from "../src/linking/links.ts";

const PR_OPENED = JSON.parse(await Bun.file("test/fixtures/github/pull_request.opened.json").text());
const ISSUE_OPENED = JSON.parse(await Bun.file("test/fixtures/github/issues.opened.json").text());
const REPO = "creative-mode/produto-x";
const PR_KEY = messageKey(REPO, "pr", 42);

const AUTORA = { login: "autora", id: 1001, html_url: "https://github.com/autora" };
const REVISOR = { login: "revisor", id: 1002, html_url: "https://github.com/revisor" };
const REVISORA = { login: "revisora", id: 1004, html_url: "https://github.com/revisora" };
const DISCORD = { autora: "300000000000000001", revisor: "300000000000000002", revisora: "300000000000000004" };

type Sent = { kind: "send" | "reply"; channelId: string; messageId: string; replyTo?: string; message: OutgoingMessage };

/** In-memory Discord. Every call yields first, so concurrent events really interleave. */
class FakeGateway implements PostGateway {
  posts: Sent[] = [];
  edits: { messageId: string; message: OutgoingMessage }[] = [];
  deleted = new Set<string>();
  private next = 1;

  async send(channelId: string, message: OutgoingMessage) {
    await Bun.sleep(1);
    const messageId = `m${this.next++}`;
    this.posts.push({ kind: "send", channelId, messageId, message });
    return messageId;
  }

  async edit(_channelId: string, messageId: string, message: OutgoingMessage) {
    await Bun.sleep(1);
    if (this.deleted.has(messageId)) return false;
    this.edits.push({ messageId, message });
    return true;
  }

  async reply(channelId: string, messageId: string, message: OutgoingMessage) {
    await Bun.sleep(1);
    const id = `m${this.next++}`;
    this.posts.push({ kind: "reply", channelId, messageId: id, replyTo: messageId, message });
    return id;
  }

  get sends() {
    return this.posts.filter((p) => p.kind === "send");
  }
  get replies() {
    return this.posts.filter((p) => p.kind === "reply");
  }
}

function pr(action: string, changes: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const payload = structuredClone(PR_OPENED);
  payload.action = action;
  Object.assign(payload.pull_request, changes);
  return Object.assign(payload, extra);
}

function issue(action: string, changes: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const payload = structuredClone(ISSUE_OPENED);
  payload.action = action;
  Object.assign(payload.issue, changes);
  return Object.assign(payload, extra);
}

describe("GitHub handlers", () => {
  let db: Database;
  let product: Product;
  let gateway: FakeGateway;
  let messages: GithubMessageStore;
  let handle: GithubEventHandler;
  let delivery = 0;

  const event = (name: GithubEventName, payload: Record<string, unknown>) =>
    handle({ name, deliveryId: `d${delivery++}`, payload, product });

  beforeEach(async () => {
    product = (await loadConfig("config/config.example.json")).products[0]!;
    db = openDatabase(":memory:");
    const link = db.query("INSERT INTO github_links (discord_id, github_id, github_login, linked_at) VALUES (?, ?, ?, 0)");
    link.run(DISCORD.autora, AUTORA.id, AUTORA.login);
    link.run(DISCORD.revisor, REVISOR.id, REVISOR.login);
    link.run(DISCORD.revisora, REVISORA.id, REVISORA.login);
    gateway = new FakeGateway();
    messages = new GithubMessageStore(db);
    handle = createGithubHandler({ gateway, messages, links: new GithubLinks(db) });
  });

  test("a PR opened with 2 reviewers gives one message in the product channel and two pings", async () => {
    const reviewers = { requested_reviewers: [REVISOR, REVISORA] };
    // GitHub sends opened and one review_requested per reviewer almost at once.
    await Promise.all([
      event("pull_request", pr("opened", reviewers)),
      event("pull_request", pr("review_requested", reviewers, { requested_reviewer: REVISOR })),
      event("pull_request", pr("review_requested", reviewers, { requested_reviewer: REVISORA })),
    ]);

    expect(gateway.sends).toHaveLength(1);
    const [message] = gateway.sends;
    expect(message!.channelId).toBe(product.githubChannelId);
    expect(messages.get(PR_KEY)).toEqual({ channelId: product.githubChannelId, messageId: message!.messageId });

    const embed = message!.message.embeds![0]!;
    const field = (name: string) => embed.fields!.find((f) => f.name === name)?.value;
    expect(embed.title).toBe("PR #42: feat: exportar relatórios em PDF");
    expect(field("Estado")).toBe("Aberta");
    expect(field("Quem fez")).toBe(`<@${DISCORD.autora}>`);
    expect(field("Quem revê")).toBe(`<@${DISCORD.revisor}>, <@${DISCORD.revisora}>`);
    expect(message!.message.pingUserIds).toBeUndefined(); // the embed itself pings no one

    const pings = gateway.replies.flatMap((r) => r.message.pingUserIds ?? []);
    expect(pings.sort()).toEqual([DISCORD.revisor, DISCORD.revisora].sort());
    expect(gateway.replies.every((r) => r.replyTo === message!.messageId)).toBe(true);
  });

  test("merge and close update the same message and reply to it, without pings", async () => {
    await event("pull_request", pr("opened"));
    const { messageId } = gateway.sends[0]!;

    await event("pull_request", pr("closed", { state: "closed", merged: true, merged_by: REVISOR }));
    expect(gateway.sends).toHaveLength(1);
    expect(gateway.edits.at(-1)!.messageId).toBe(messageId);
    expect(gateway.edits.at(-1)!.message.embeds![0]!.fields![0]!.value).toBe("Merged");
    expect(gateway.replies.at(-1)!.replyTo).toBe(messageId);
    expect(gateway.replies.at(-1)!.message.content).toBe(`🎉 Merge feito por <@${DISCORD.revisor}> em \`DEV\`.`);

    await event("pull_request", pr("closed", { state: "closed", merged: false }));
    expect(gateway.edits.at(-1)!.message.embeds![0]!.fields![0]!.value).toBe("Fechada");
    expect(gateway.replies.at(-1)!.message.content).toBe(`❌ <@${DISCORD.autora}> fechou a PR sem merge.`);
    expect(gateway.replies.every((r) => !r.message.pingUserIds?.length)).toBe(true);
  });

  test("updates without a message don't create one; synchronize and team requests are ignored", async () => {
    await event("pull_request", pr("labeled"));
    await event("pull_request", pr("closed", { state: "closed", merged: true }));
    await event("pull_request", pr("synchronize"));
    await event("pull_request", pr("review_requested", {}, { requested_team: { name: "backend" } }));
    await event("issues", issue("closed", { state: "closed", state_reason: "completed" }));
    expect(gateway.posts).toHaveLength(0);
    expect(gateway.edits).toHaveLength(0);
  });

  test("unlinked users appear as profile links and are never pinged", async () => {
    const stranger = { login: "visitante", id: 9999, html_url: "https://github.com/visitante" };
    await event("pull_request", pr("opened", { user: stranger }));
    await event("pull_request", pr("review_requested", {}, { requested_reviewer: stranger }));
    const field = gateway.sends[0]!.message.embeds![0]!.fields!.find((f) => f.name === "Quem fez");
    expect(field!.value).toBe("[visitante](https://github.com/visitante)");
    expect(gateway.replies[0]!.message.content).toContain("[visitante](https://github.com/visitante)");
    expect(gateway.replies[0]!.message.pingUserIds).toBeUndefined();
  });

  test("a deleted message is sent again and the database is updated", async () => {
    await event("pull_request", pr("opened"));
    gateway.deleted.add(gateway.sends[0]!.messageId);
    await event("pull_request", pr("labeled", { labels: [{ name: "urgente" }] }));
    expect(gateway.sends).toHaveLength(2);
    expect(messages.get(PR_KEY)!.messageId).toBe(gateway.sends[1]!.messageId);
  });

  test("reviews reply to the PR message without rebuilding it", async () => {
    await event("pull_request", pr("opened"));
    const review = (state: string, body: string | null = null) => ({ ...pr("submitted"), review: { state, body, user: REVISOR } });
    await event("pull_request_review", review("approved"));
    await event("pull_request_review", review("changes_requested"));
    await event("pull_request_review", review("commented", "<!-- x -->Falta um teste."));
    await event("pull_request_review", review("commented", "")); // no text: ignored
    expect(gateway.edits).toHaveLength(0);
    expect(gateway.replies.map((r) => r.message.content)).toEqual([
      `✅ <@${DISCORD.revisor}> aprovou.`,
      `🔁 <@${DISCORD.revisor}> pediu alterações.`,
      `💬 <@${DISCORD.revisor}> comentou: Falta um teste.`,
    ]);
  });

  test("issues: opened creates, assigned and closed reply to the same message", async () => {
    await event("issues", issue("opened"));
    await event("issues", issue("assigned", { assignees: [AUTORA] }, { assignee: AUTORA, sender: REVISOR }));
    await event("issues", issue("closed", { state: "closed", state_reason: "not_planned" }, { sender: REVISOR }));

    expect(gateway.sends).toHaveLength(1);
    expect(messages.get(messageKey(REPO, "issue", 41))).toBeDefined();
    const last = gateway.edits.at(-1)!.message.embeds![0]!;
    expect(last.fields![0]!.value).toBe("Fechada (não planeada)");
    expect(gateway.replies.map((r) => r.message.content)).toEqual([
      `👤 <@${DISCORD.revisor}> atribuiu a issue a <@${DISCORD.autora}>.`,
      `🚫 <@${DISCORD.revisor}> fechou a issue (não planeada).`,
    ]);
  });
});
