import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { startServer } from "../src/server.ts";

let server: Server<undefined> | undefined;
afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

describe("server", () => {
  test("GET /healthz returns 200 with component state", async () => {
    server = startServer({ port: 0, health: () => ({ discord: "connecting" }) });
    const res = await fetch(new URL("/healthz", server.url));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", discord: "connecting" });
  });

  test("unknown paths return 404 and wrong methods don't reach /healthz", async () => {
    server = startServer({ port: 0, health: () => ({ discord: "ready" }) });
    expect((await fetch(new URL("/nada", server.url))).status).toBe(404);
    expect((await fetch(new URL("/healthz", server.url), { method: "POST" })).status).toBe(404);
  });

  test("feature routes are mounted", async () => {
    server = startServer({
      port: 0,
      health: () => ({ discord: "ready" }),
      routes: { "/extra": { POST: () => new Response(null, { status: 202 }) } },
    });
    expect((await fetch(new URL("/extra", server.url), { method: "POST" })).status).toBe(202);
  });
});
