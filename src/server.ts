// HTTP server (Bun.serve with `routes`). Feature modules (GitHub webhook, /vincular) add their own routes.

import type { Server } from "bun";

export interface Health {
  discord: "connecting" | "ready";
  [component: string]: unknown;
}

export type Routes = Record<string, ((req: Request) => Response | Promise<Response>) | Record<string, (req: Request) => Response | Promise<Response>>>;

export interface ServerOptions {
  port: number;
  /** Reports component state for /healthz. */
  health: () => Health;
  routes?: Routes;
}

export function startServer({ port, health, routes = {} }: ServerOptions): Server<undefined> {
  return Bun.serve({
    port,
    routes: {
      ...routes,
      "/healthz": {
        GET: () => Response.json({ status: "ok", ...health() }),
      },
    },
    fetch: () => new Response("Not Found", { status: 404 }),
    error: () => new Response("Internal Server Error", { status: 500 }),
  });
}
