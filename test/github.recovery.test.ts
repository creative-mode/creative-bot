import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import { DeliveryStore } from "../src/github/deliveries.ts";
import { createGithubWebhook, WEBHOOK_PATH } from "../src/github/routes.ts";
import { sign } from "../src/github/signature.ts";

test.each(["before handler", "during handler"])("accepted deliveries survive process death %s", async (phase) => {
  const dir = mkdtempSync(join(tmpdir(), "webhook-restart-"));
  const path = join(dir, "queue.sqlite");
  const body = JSON.stringify({ repository: { full_name: "creative-mode/produto-x" }, action: "opened" });
  const request = (id: string) => new Request("http://localhost" + WEBHOOK_PATH, {
    method: "POST", body, headers: {
      "x-hub-signature-256": sign("synthetic", body), "x-github-event": "issues", "x-github-delivery": id,
    },
  });
  const child = Bun.spawn([process.execPath, "-e", `
    import { openDatabase } from "./src/db.ts";
    import { DeliveryStore } from "./src/github/deliveries.ts";
    import { createGithubWebhook, WEBHOOK_PATH } from "./src/github/routes.ts";
    import { loadConfig } from "./src/config.ts";
    const webhook = createGithubWebhook({ config: await loadConfig("config/config.example.json"),
      secret: "synthetic", deliveries: new DeliveryStore(openDatabase(process.argv[1])),
      handle: () => new Promise(() => { console.log("handler"); }) });
    if (process.argv[2] === "during handler") webhook.start?.();
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, routes: webhook.routes });
    console.log(server.port);
  `, path, phase], { stdout: "pipe" });
  try {
    const reader = child.stdout.getReader();
    const port = Number(new TextDecoder().decode((await reader.read()).value).trim());
    for (const id of ["old", "next"]) {
      const req = request(id);
      const responses = await Promise.all(Array.from({ length: 4 }, () =>
        fetch("http://127.0.0.1:" + port + WEBHOOK_PATH, { method: "POST", headers: req.headers, body }),
      ));
      expect(responses.map(response => response.status)).toEqual([202, 202, 202, 202]);
      expect((await Promise.all(responses.map(response => response.text()))).sort()).toEqual([
        "Accepted", "Duplicate delivery", "Duplicate delivery", "Duplicate delivery",
      ]);
    }
    if (phase === "during handler") {
      expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("handler");
    }
    child.kill("SIGKILL");
    expect(await child.exited).toBe(137);
    const db = openDatabase(path);
    try {
      const seen: string[] = [];
      const webhook = createGithubWebhook({ config: await loadConfig("config/config.example.json"),
        secret: "synthetic", deliveries: new DeliveryStore(db), handle: async e => { seen.push(e.deliveryId); } });
      const post = (webhook.routes[WEBHOOK_PATH] as Record<string, (request: Request) => Response | Promise<Response>>).POST!;
      await post(request("new"));
      expect(seen).toEqual([]);
      webhook.start();
      await webhook.idle();
      expect(seen).toEqual(["old", "next", "new"]);
      await post(request("old"));
      await webhook.idle();
      expect(seen).toHaveLength(3);
      expect(db.query("SELECT count(*) AS n FROM deliveries WHERE payload IS NOT NULL").get()).toEqual({ n: 0 });
    } finally { db.close(); }
  } finally {
    child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
});
