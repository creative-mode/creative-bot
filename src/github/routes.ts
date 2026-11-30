// POST /webhooks/github: verify the signature, ignore ping, route by repository, dedupe,
// answer 202 and process in the background (PLANO.md, section 6.1).

import { productByRepo, type Config, type Product } from "../config.ts";
import type { Routes } from "../server.ts";
import { log } from "../util/log.ts";
import type { DeliveryStore } from "./deliveries.ts";
import { verifySignature } from "./signature.ts";

export const WEBHOOK_PATH = "/webhooks/github";
export const HANDLED_EVENTS = ["pull_request", "pull_request_review", "issues"] as const;
export type GithubEventName = (typeof HANDLED_EVENTS)[number];

export interface GithubEvent {
  name: GithubEventName;
  deliveryId: string;
  /** Parsed JSON body. Untyped here: each handler narrows what it reads. */
  payload: Record<string, unknown>;
  product: Product;
}

export type GithubEventHandler = (event: GithubEvent) => Promise<void>;

export interface GithubWebhookOptions {
  secret: string;
  config: Config;
  deliveries: DeliveryStore;
  handle: GithubEventHandler;
}

export interface GithubWebhook {
  routes: Routes;
  /** Resolves when every delivery being processed in the background has finished (tests, shutdown). */
  idle(): Promise<void>;
}

const text = (status: number, body: string) => new Response(body, { status });

function isHandled(name: string): name is GithubEventName {
  return (HANDLED_EVENTS as readonly string[]).includes(name);
}

function repositoryName(payload: Record<string, unknown>): string | undefined {
  const repo = payload.repository;
  if (typeof repo !== "object" || repo === null) return undefined;
  const fullName = (repo as Record<string, unknown>).full_name;
  return typeof fullName === "string" ? fullName : undefined;
}

export function createGithubWebhook({ secret, config, deliveries, handle }: GithubWebhookOptions): GithubWebhook {
  const pending = new Set<Promise<void>>();

  const run = async (event: GithubEvent) => {
    try {
      await handle(event);
      deliveries.complete(event.deliveryId);
    } catch (error) {
      deliveries.release(event.deliveryId);
      log.error(`GitHub: falha ao processar a entrega ${event.deliveryId} (${event.name}); fica disponível para Redeliver.`, error);
    }
  };

  const receive = async (req: Request): Promise<Response> => {
    // Raw body first: the signature covers the exact bytes GitHub sent.
    const body = await req.text();
    if (!verifySignature(secret, body, req.headers.get("x-hub-signature-256"))) {
      log.warn("GitHub: pedido com assinatura inválida recusado.");
      return text(401, "Invalid signature");
    }

    const name = req.headers.get("x-github-event") ?? "";
    const deliveryId = req.headers.get("x-github-delivery") ?? "";
    if (name === "ping") return text(200, "pong");
    if (!deliveryId) return text(400, "Missing x-github-delivery");
    if (!isHandled(name)) return text(202, "Ignored event");

    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(body);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
      payload = parsed as Record<string, unknown>;
    } catch {
      return text(400, "Invalid JSON");
    }

    const repo = repositoryName(payload);
    const product = repo ? productByRepo(config, repo) : undefined;
    if (!product) {
      log.info(`GitHub: ${name} de ${repo ?? "repositório desconhecido"} ignorado (sem produto).`);
      return text(202, "Ignored repository");
    }

    if (!deliveries.claim(deliveryId)) return text(202, "Duplicate delivery");

    const job = run({ name, deliveryId, payload, product });
    pending.add(job);
    void job.finally(() => pending.delete(job));
    return text(202, "Accepted");
  };

  return {
    routes: { [WEBHOOK_PATH]: { POST: receive } },
    idle: async () => {
      while (pending.size > 0) await Promise.all(pending);
    },
  };
}
