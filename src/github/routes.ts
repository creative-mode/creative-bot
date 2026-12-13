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
  isReady?: () => boolean;
}

export interface GithubWebhook {
  routes: Routes;
  start(): void;
  stop(): void;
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

// One worker per database. FIFO follows acceptance order, including equal timestamps.
export function createGithubWebhook({ secret, config, deliveries, handle, isReady = () => true }: GithubWebhookOptions): GithubWebhook {
  let started = false;
  let wakeup = false;
  let job: Promise<void> | undefined;

  const drain = async () => {
    while (started && isReady()) {
      const delivery = deliveries.next();
      if (!delivery) return;
      const { id, event, payload: body } = delivery;
      try {
        const payload = JSON.parse(body) as Record<string, unknown>;
        const repo = repositoryName(payload);
        const product = repo ? productByRepo(config, repo) : undefined;
        if (!isHandled(event) || !product) throw new Error("Stored delivery cannot be routed");
        await handle({ name: event, deliveryId: id, payload, product });
      } catch {
        deliveries.fail(id);
        log.error(`GitHub: falha na entrega ${id}; requer Redeliver.`);
        continue;
      }
      deliveries.complete(id);
    }
  };

  const startDrain = () => {
    if (!started || !isReady()) return;
    if (job) {
      wakeup = true;
      return;
    }
    wakeup = false;
    job = Promise.resolve().then(drain).catch(() => {
      log.error("GitHub: falha SQLite na fila de entregas.");
    }).finally(() => {
      job = undefined;
      if (wakeup) startDrain();
    });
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

    let accepted: boolean;
    try {
      accepted = deliveries.accept(deliveryId, name, body);
    } catch {
      log.error("GitHub: falha ao guardar entrega no SQLite.");
      return text(503, "Delivery unavailable");
    }
    startDrain();
    return text(202, accepted ? "Accepted" : "Duplicate delivery");
  };

  return {
    routes: { [WEBHOOK_PATH]: { POST: receive } },
    start: () => {
      started = true;
      const legacy = deliveries.countLegacy();
      if (legacy > 0) log.warn(`GitHub: ${legacy} entregas antigas sem payload requerem Redeliver.`);
      startDrain();
    },
    stop: () => { started = false; },
    idle: async () => { while (job) await job; },
  };
}
