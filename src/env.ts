// Environment variables (PLANO.md, section 4). Validated once at startup; fails fast with every problem listed.

export interface Env {
  discordToken: string;
  discordClientId: string;
  discordClientSecret: string;
  /** Public base URL without trailing slash, e.g. https://bot.example.com */
  publicBaseUrl: string;
  githubWebhookSecret: string;
  /** Classifier: any OpenAI-compatible API (OpenRouter, Hugging Face, OpenAI…). Moderation needs all three. */
  classifierBaseUrl: string | undefined;
  classifierApiKey: string | undefined;
  /** Models tried in order (CLASSIFIER_MODEL, comma-separated). Empty when unset. */
  classifierModels: string[];
  port: number;
  configPath: string;
  databasePath: string;
}

export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Variáveis de ambiente inválidas:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "EnvError";
  }
}

const DEFAULT_PORT = 3000;
const DEFAULT_CONFIG_PATH = "config/config.json";
const DEFAULT_DATABASE_PATH = "data/bot.sqlite";

type Source = Record<string, string | undefined>;

export function loadEnv(source: Source = process.env): Env {
  const problems: string[] = [];

  const optional = (name: string): string | undefined => {
    const value = source[name]?.trim();
    return value ? value : undefined;
  };
  const required = (name: string): string => {
    const value = optional(name);
    if (!value) problems.push(`${name} é obrigatória.`);
    return value ?? "";
  };

  const discordToken = required("DISCORD_TOKEN");
  const discordClientId = required("DISCORD_CLIENT_ID");
  const discordClientSecret = required("DISCORD_CLIENT_SECRET");
  const githubWebhookSecret = required("GITHUB_WEBHOOK_SECRET");

  if (discordClientId && !/^\d{17,20}$/.test(discordClientId)) {
    problems.push("DISCORD_CLIENT_ID tem de ser o ID numérico da aplicação no Discord.");
  }

  let publicBaseUrl = required("PUBLIC_BASE_URL");
  if (publicBaseUrl) {
    try {
      const url = new URL(publicBaseUrl);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("protocol");
      if (url.search || url.hash) throw new Error("query");
      publicBaseUrl = url.toString().replace(/\/+$/, "");
    } catch {
      problems.push("PUBLIC_BASE_URL tem de ser um URL http(s) sem query nem fragmento, ex.: https://bot.exemplo.ao");
    }
  }

  let port = DEFAULT_PORT;
  const rawPort = optional("PORT");
  if (rawPort !== undefined) {
    port = Number(rawPort);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      problems.push("PORT tem de ser um número inteiro entre 0 e 65535.");
    }
  }

  const classifierBaseUrl = optional("CLASSIFIER_BASE_URL");
  if (classifierBaseUrl !== undefined && !/^https?:\/\/[^\s]+$/.test(classifierBaseUrl)) {
    problems.push("CLASSIFIER_BASE_URL tem de ser um URL http(s), ex.: https://openrouter.ai/api/v1");
  }
  const classifierModels = (optional("CLASSIFIER_MODEL") ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);

  if (problems.length > 0) throw new EnvError(problems);

  return {
    discordToken,
    discordClientId,
    discordClientSecret,
    publicBaseUrl,
    githubWebhookSecret,
    classifierBaseUrl: classifierBaseUrl?.replace(/\/+$/, ""),
    classifierApiKey: optional("CLASSIFIER_API_KEY"),
    classifierModels,
    port,
    configPath: optional("CONFIG_PATH") ?? DEFAULT_CONFIG_PATH,
    databasePath: optional("DATABASE_PATH") ?? DEFAULT_DATABASE_PATH,
  };
}

export function moderationEnabled(env: Env): boolean {
  return env.classifierBaseUrl !== undefined && env.classifierApiKey !== undefined && env.classifierModels.length > 0;
}
