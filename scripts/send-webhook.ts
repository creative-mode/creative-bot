// Sends a signed GitHub webhook payload to a running bot, for manual tests.
//
//   bun run webhook:send <event> <payload.json> [--url http://localhost:3000] [--delivery <id>] [--repo owner/repo]
//
// The secret is GITHUB_WEBHOOK_SECRET (Bun loads .env automatically). Reusing --delivery simulates a GitHub Redeliver.

import { parseArgs } from "node:util";
import { WEBHOOK_PATH } from "../src/github/routes.ts";
import { sign } from "../src/github/signature.ts";

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    url: { type: "string", default: `http://localhost:${process.env.PORT || 3000}` },
    delivery: { type: "string" },
    repo: { type: "string" },
  },
});

const [event, file] = positionals;
const secret = process.env.GITHUB_WEBHOOK_SECRET;
if (!event || !file) {
  console.error("Uso: bun run webhook:send <evento> <payload.json> [--url URL] [--delivery ID] [--repo dono/repo]");
  console.error("Exemplo: bun run webhook:send pull_request test/fixtures/github/pull_request.opened.json");
  process.exit(1);
}
if (!secret) {
  console.error("GITHUB_WEBHOOK_SECRET não está definida (.env).");
  process.exit(1);
}

const payload = JSON.parse(await Bun.file(file).text());
if (values.repo) payload.repository = { ...payload.repository, full_name: values.repo };
const body = JSON.stringify(payload);
const delivery = values.delivery ?? crypto.randomUUID();

const res = await fetch(new URL(WEBHOOK_PATH, values.url), {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-github-event": event,
    "x-github-delivery": delivery,
    "x-hub-signature-256": sign(secret, body),
  },
  body,
});
console.log(`${res.status} ${await res.text()} (entrega ${delivery})`);
process.exit(res.ok ? 0 : 1);
