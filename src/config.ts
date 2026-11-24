// config.json (PLANO.md, section 4). Validated manually at startup; every problem is reported with its path.

export interface WatchedChannel {
  channelId: string;
  purpose: string;
}

export interface Product {
  id: string;
  name: string;
  roleId: string;
  /** Lowercased "owner/repo". */
  repos: string[];
  githubChannelId: string;
  watchedChannels: WatchedChannel[];
}

export interface ModerationConfig {
  dryRun: boolean;
  logChannelId: string;
  moderatorRoleId: string;
  timeoutMinutes: number;
  strikeWindowDays: number;
  strikeCooldownSeconds: number;
  minConfidence: number;
  minMessageLength: number;
  contextMessages: number;
}

export interface OnboardingConfig {
  welcomeChannelId: string;
  newMemberRoleId: string;
  memberRoleId: string;
  rules: string[];
}

export interface Config {
  guildId: string;
  products: Product[];
  moderation: ModerationConfig;
  onboarding: OnboardingConfig;
}

export class ConfigError extends Error {
  constructor(
    readonly source: string,
    readonly problems: string[],
  ) {
    super(`Configuração inválida em ${source}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Discord's string select menu allows at most 25 options (onboarding panel). */
export const MAX_PRODUCTS = 25;

const SNOWFLAKE = /^\d{17,20}$/;
const PRODUCT_ID = /^[a-z0-9][a-z0-9-]*$/;
const REPO = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;

// Defaults for the tuning knobs; ids and texts have no default.
const MODERATION_DEFAULTS = {
  dryRun: true,
  timeoutMinutes: 10,
  strikeWindowDays: 14,
  strikeCooldownSeconds: 300,
  minConfidence: 0.8,
  minMessageLength: 15,
  contextMessages: 5,
} as const;

type Obj = Record<string, unknown>;

class Validator {
  readonly problems: string[] = [];

  fail(path: string, message: string): void {
    this.problems.push(`${path}: ${message}`);
  }

  object(value: unknown, path: string): Obj | undefined {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Obj;
    this.fail(path, "tem de ser um objecto.");
    return undefined;
  }

  array(value: unknown, path: string): unknown[] {
    if (Array.isArray(value)) return value;
    this.fail(path, "tem de ser uma lista.");
    return [];
  }

  string(value: unknown, path: string): string {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    this.fail(path, "tem de ser um texto não vazio.");
    return "";
  }

  snowflake(value: unknown, path: string): string {
    if (typeof value === "string" && SNOWFLAKE.test(value)) return value;
    this.fail(path, "tem de ser um ID do Discord (texto só com dígitos, ex.: \"123456789012345678\").");
    return "";
  }

  boolean(value: unknown, path: string, fallback: boolean): boolean {
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    this.fail(path, "tem de ser true ou false.");
    return fallback;
  }

  number(value: unknown, path: string, fallback: number, opts: { min: number; max?: number; integer?: boolean }): number {
    if (value === undefined) return fallback;
    const ok =
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= opts.min &&
      (opts.max === undefined || value <= opts.max) &&
      (!opts.integer || Number.isInteger(value));
    if (ok) return value;
    const range = opts.max === undefined ? `>= ${opts.min}` : `entre ${opts.min} e ${opts.max}`;
    this.fail(path, `tem de ser um número${opts.integer ? " inteiro" : ""} ${range}.`);
    return fallback;
  }
}

export function parseConfig(raw: unknown, source = "config.json"): Config {
  const v = new Validator();
  const root = v.object(raw, "(raiz)") ?? {};

  const guildId = v.snowflake(root.guildId, "guildId");

  const productIds = new Set<string>();
  const repoOwner = new Map<string, string>();
  const rawProducts = v.array(root.products, "products");
  if (Array.isArray(root.products) && rawProducts.length === 0) v.fail("products", "tem de ter pelo menos um produto.");
  if (rawProducts.length > MAX_PRODUCTS) v.fail("products", `tem no máximo ${MAX_PRODUCTS} produtos (limite do menu do Discord).`);

  const products: Product[] = rawProducts.map((item, i) => {
    const path = `products[${i}]`;
    const p = v.object(item, path) ?? {};

    const id = v.string(p.id, `${path}.id`);
    if (id && !PRODUCT_ID.test(id)) v.fail(`${path}.id`, "só pode ter minúsculas, dígitos e hífens.");
    if (id && productIds.has(id)) v.fail(`${path}.id`, `"${id}" está repetido.`);
    productIds.add(id);

    const repos = v.array(p.repos, `${path}.repos`).map((r, j) => {
      const repo = v.string(r, `${path}.repos[${j}]`).toLowerCase();
      if (repo && !REPO.test(repo)) v.fail(`${path}.repos[${j}]`, "tem de ter o formato \"org/repo\".");
      const owner = repoOwner.get(repo);
      if (repo && owner !== undefined) v.fail(`${path}.repos[${j}]`, `"${repo}" já pertence ao produto "${owner}".`);
      repoOwner.set(repo, id);
      return repo;
    });

    const watchedChannels = v.array(p.watchedChannels ?? [], `${path}.watchedChannels`).map((w, j) => {
      const wpath = `${path}.watchedChannels[${j}]`;
      const wc = v.object(w, wpath) ?? {};
      return { channelId: v.snowflake(wc.channelId, `${wpath}.channelId`), purpose: v.string(wc.purpose, `${wpath}.purpose`) };
    });

    return {
      id,
      name: v.string(p.name, `${path}.name`),
      roleId: v.snowflake(p.roleId, `${path}.roleId`),
      repos,
      githubChannelId: v.snowflake(p.githubChannelId, `${path}.githubChannelId`),
      watchedChannels,
    };
  });

  const watched = new Set<string>();
  products.forEach((p, i) =>
    p.watchedChannels.forEach((w, j) => {
      if (w.channelId && watched.has(w.channelId)) {
        v.fail(`products[${i}].watchedChannels[${j}].channelId`, "este canal já está vigiado noutro sítio.");
      }
      watched.add(w.channelId);
    }),
  );

  const m = v.object(root.moderation, "moderation") ?? {};
  const moderation: ModerationConfig = {
    dryRun: v.boolean(m.dryRun, "moderation.dryRun", MODERATION_DEFAULTS.dryRun),
    logChannelId: v.snowflake(m.logChannelId, "moderation.logChannelId"),
    moderatorRoleId: v.snowflake(m.moderatorRoleId, "moderation.moderatorRoleId"),
    // Discord caps timeouts at 28 days.
    timeoutMinutes: v.number(m.timeoutMinutes, "moderation.timeoutMinutes", MODERATION_DEFAULTS.timeoutMinutes, { min: 1, max: 40320, integer: true }),
    strikeWindowDays: v.number(m.strikeWindowDays, "moderation.strikeWindowDays", MODERATION_DEFAULTS.strikeWindowDays, { min: 1, integer: true }),
    strikeCooldownSeconds: v.number(m.strikeCooldownSeconds, "moderation.strikeCooldownSeconds", MODERATION_DEFAULTS.strikeCooldownSeconds, { min: 0, integer: true }),
    minConfidence: v.number(m.minConfidence, "moderation.minConfidence", MODERATION_DEFAULTS.minConfidence, { min: 0, max: 1 }),
    minMessageLength: v.number(m.minMessageLength, "moderation.minMessageLength", MODERATION_DEFAULTS.minMessageLength, { min: 0, integer: true }),
    contextMessages: v.number(m.contextMessages, "moderation.contextMessages", MODERATION_DEFAULTS.contextMessages, { min: 0, max: 50, integer: true }),
  };

  const o = v.object(root.onboarding, "onboarding") ?? {};
  const rules = v.array(o.rules, "onboarding.rules").map((r, i) => v.string(r, `onboarding.rules[${i}]`));
  if (Array.isArray(o.rules) && rules.length === 0) v.fail("onboarding.rules", "tem de ter pelo menos uma regra.");
  const onboarding: OnboardingConfig = {
    welcomeChannelId: v.snowflake(o.welcomeChannelId, "onboarding.welcomeChannelId"),
    newMemberRoleId: v.snowflake(o.newMemberRoleId, "onboarding.newMemberRoleId"),
    memberRoleId: v.snowflake(o.memberRoleId, "onboarding.memberRoleId"),
    rules,
  };

  if (v.problems.length > 0) throw new ConfigError(source, v.problems);
  return { guildId, products, moderation, onboarding };
}

export async function loadConfig(path: string): Promise<Config> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    throw new ConfigError(path, ["o ficheiro não existe. Copiar config/config.example.json e preencher os IDs."]);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch (e) {
    throw new ConfigError(path, [`JSON inválido: ${(e as Error).message}`]);
  }
  return parseConfig(raw, path);
}

/** Lowercased "owner/repo" → product. */
export function productByRepo(config: Config, fullName: string): Product | undefined {
  const repo = fullName.toLowerCase();
  return config.products.find((p) => p.repos.includes(repo));
}
