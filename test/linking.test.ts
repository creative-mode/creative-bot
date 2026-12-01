import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Server } from "bun";
import { openDatabase } from "../src/db.ts";
import { createLinkingAnswers, LINKING_COMMANDS } from "../src/linking/commands.ts";
import { GithubLinks } from "../src/linking/links.ts";
import { createDiscordOAuth, githubConnection, githubUserByLogin, OAuthError, type Authorization, type DiscordOAuth } from "../src/linking/oauth.ts";
import { CALLBACK_PATH, linkingRoutes, START_PATH } from "../src/linking/routes.ts";
import { OAuthStates, STATE_TTL_MS } from "../src/linking/states.ts";
import { startServer } from "../src/server.ts";

const ANA = "300000000000000001";
const RUI = "300000000000000002";
const BASE = "https://bot.exemplo.ao";

let db: Database;
let states: OAuthStates;
let links: GithubLinks;

beforeEach(() => {
  db = openDatabase(":memory:");
  states = new OAuthStates(db);
  links = new GithubLinks(db);
});
afterEach(() => db.close());

describe("OAuthStates", () => {
  test("a state works once and only for 10 minutes", () => {
    const used = states.create(ANA, 0);
    expect(used).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(states.isValid(used, 1)).toBe(true);
    expect(states.consume(used, 1)).toBe(ANA);
    expect(states.consume(used, 2)).toBeUndefined(); // used

    const expired = states.create(ANA, 0);
    expect(states.isValid(expired, STATE_TTL_MS)).toBe(false);
    expect(states.consume(expired, STATE_TTL_MS)).toBeUndefined(); // expired
    expect(states.isValid(expired, 0)).toBe(false); // and gone

    expect(states.consume("desconhecido")).toBeUndefined(); // unknown
  });

  test("states are unique and expired ones are purged", () => {
    const a = states.create(ANA, 0);
    const b = states.create(ANA, STATE_TTL_MS);
    expect(a).not.toBe(b);
    expect(states.purge(STATE_TTL_MS)).toBe(1);
    expect(states.isValid(b, STATE_TTL_MS + 1)).toBe(true);
  });
});

describe("GithubLinks", () => {
  test("linking replaces the member's previous account and takes the account from another member", () => {
    expect(links.link(ANA, 1, "ana", 0)).toBeUndefined();
    expect(links.link(ANA, 2, "ana-nova", 0)).toBeUndefined();
    expect(links.discordIdFor(1)).toBeUndefined();
    expect(links.get(ANA)).toMatchObject({ githubId: 2, githubLogin: "ana-nova" });

    expect(links.link(RUI, 2, "ana-nova", 0)).toBe(ANA);
    expect(links.get(ANA)).toBeUndefined();
    expect(links.discordIdFor(2)).toBe(RUI);

    expect(links.unlink(RUI)).toBe(true);
    expect(links.unlink(RUI)).toBe(false);
  });
});

describe("Discord OAuth2", () => {
  test("finds the verified GitHub connection with its numeric ID", () => {
    expect(
      githubConnection([
        { type: "twitch", id: "abc", name: "ana_tv", verified: true },
        { type: "github", id: "583231", name: "octocat", verified: true },
      ]),
    ).toEqual({ id: 583231, login: "octocat" });
    expect(githubConnection([{ type: "github", id: "1", name: "x", verified: false }])).toBeUndefined();
    expect(githubConnection([])).toBeUndefined();
    expect(() => githubConnection([{ type: "github", id: "octocat", name: "octocat", verified: true }])).toThrow(OAuthError);
  });

  test("authorize URL asks for identify + connections and the exact redirect", () => {
    const oauth = createDiscordOAuth({ clientId: "123", clientSecret: "s", redirectUri: `${BASE}${CALLBACK_PATH}` });
    const url = new URL(oauth.authorizeUrl("st"));
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "123",
      scope: "identify connections",
      redirect_uri: `${BASE}/vincular/callback`,
      state: "st",
    });
  });

  test("authorize exchanges the code, reads the user and connections, and revokes the token", async () => {
    const calls: string[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url.replace("https://discord.com/api/v10", "")}`);
      if (url.endsWith("/oauth2/token")) {
        expect(init?.headers).toMatchObject({ authorization: `Basic ${btoa("123:s")}` });
        expect(String(init?.body)).toContain("code=abc");
        return Response.json({ access_token: "tok" });
      }
      if (url.endsWith("/users/@me")) return Response.json({ id: ANA });
      if (url.endsWith("/users/@me/connections")) return Response.json([{ type: "github", id: "42", name: "ana", verified: true }]);
      return new Response(null, { status: 200 });
    };
    const oauth = createDiscordOAuth({ clientId: "123", clientSecret: "s", redirectUri: "r", fetch });
    expect(await oauth.authorize("abc")).toEqual({ discordId: ANA, github: { id: 42, login: "ana" } });
    expect(calls).toEqual(["POST /oauth2/token", "GET /users/@me", "GET /users/@me/connections", "POST /oauth2/token/revoke"]);
  });

  test("GitHub user lookup: found, 404 and invalid login", async () => {
    const fetch = async (input: string | URL | Request) =>
      String(input).endsWith("/users/octocat") ? Response.json({ id: 583231, login: "octocat" }) : new Response("{}", { status: 404 });
    expect(await githubUserByLogin("octocat", fetch)).toEqual({ id: 583231, login: "octocat" });
    expect(await githubUserByLogin("nao-existe", fetch)).toBeUndefined();
    expect(await githubUserByLogin("../repos", fetch)).toBeUndefined();
  });
});

describe("GET /vincular/*", () => {
  let server: Server<undefined>;
  let authorization: Authorization | Error;

  const oauth: DiscordOAuth = {
    authorizeUrl: (state) => `https://discord.com/oauth2/authorize?state=${state}`,
    authorize: async () => {
      if (authorization instanceof Error) throw authorization;
      return authorization;
    },
  };

  beforeEach(() => {
    authorization = { discordId: ANA, github: { id: 42, login: "ana" } };
    server = startServer({ port: 0, health: () => ({ discord: "ready" }), routes: linkingRoutes({ states, links, oauth }) });
  });
  afterEach(async () => {
    await server.stop(true);
  });

  const get = (path: string) => fetch(new URL(path, server.url), { redirect: "manual" });
  const callback = (state: string, extra = "&code=abc") => get(`${CALLBACK_PATH}?state=${state}${extra}`);

  test("start redirects to Discord only with a valid state, without using it up", async () => {
    const state = states.create(ANA);
    const res = await get(`${START_PATH}?state=${state}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://discord.com/oauth2/authorize?state=${state}`);
    expect(states.isValid(state)).toBe(true);
    expect((await get(`${START_PATH}?state=desconhecido`)).status).toBe(400);
  });

  test("callback links the account and the state cannot be used again", async () => {
    const state = states.create(ANA);
    const res = await callback(state);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<strong>ana</strong>");
    expect(links.discordIdFor(42)).toBe(ANA);

    expect((await callback(state)).status).toBe(400);
  });

  test("used, expired or unknown states are refused", async () => {
    const expired = states.create(ANA, Date.now() - STATE_TTL_MS - 1);
    expect((await callback(expired)).status).toBe(400);
    expect((await callback("desconhecido")).status).toBe(400);
    expect((await callback("")).status).toBe(400);
    expect(links.get(ANA)).toBeUndefined();
  });

  test("consent from a different Discord account is refused", async () => {
    authorization = { discordId: RUI, github: { id: 7, login: "rui" } };
    const res = await callback(states.create(ANA));
    expect(res.status).toBe(403);
    expect(links.get(ANA)).toBeUndefined();
    expect(links.get(RUI)).toBeUndefined();
  });

  test("no GitHub on the profile, cancelled consent and Discord errors get clear pages", async () => {
    authorization = { discordId: ANA };
    const noGithub = await callback(states.create(ANA));
    expect(noGithub.status).toBe(400);
    expect(await noGithub.text()).toContain("Ligações");

    expect((await callback(states.create(ANA), "&error=access_denied")).status).toBe(400);

    authorization = new OAuthError("Discord respondeu 500");
    expect((await callback(states.create(ANA))).status).toBe(502);
    expect(links.get(ANA)).toBeUndefined();
  });

  test("user data in pages is escaped", async () => {
    authorization = { discordId: ANA, github: { id: 42, login: "<script>x</script>" } };
    const html = await (await callback(states.create(ANA))).text();
    expect(html).not.toContain("<script>x");
    expect(html).toContain("&#60;script&#62;");
  });
});

describe("linking commands", () => {
  const github = async (login: string) => (login.toLowerCase() === "octocat" ? { id: 583231, login: "octocat" } : undefined);
  const answers = () => createLinkingAnswers({ states, links, publicBaseUrl: BASE, githubUser: github });

  test("commands: /vincular with iniciar and ver, /desvincular and an admin-only /vincular-admin", () => {
    expect(LINKING_COMMANDS.map((c) => c.name)).toEqual(["vincular", "desvincular", "vincular-admin"]);
    expect(LINKING_COMMANDS[0]!.options!.map((o) => o.name)).toEqual(["iniciar", "ver"]);
    expect(LINKING_COMMANDS[2]!.default_member_permissions).toBe("8"); // Administrator
  });

  test("iniciar gives a personal link with a fresh state", () => {
    const text = answers().start(ANA);
    const state = text.match(/state=([A-Za-z0-9_-]+)>/)![1]!;
    expect(text).toContain(`<${BASE}/vincular/start?state=${state}>`);
    expect(states.consume(state)).toBe(ANA);
  });

  test("ver and desvincular", () => {
    const a = answers();
    expect(a.view(ANA)).toContain("/vincular iniciar");
    links.link(ANA, 42, "ana");
    expect(a.view(ANA)).toContain("[ana](<https://github.com/ana>)");
    expect(a.unlink(ANA)).toBe("A tua conta do GitHub foi desligada.");
    expect(a.unlink(ANA)).toBe("Não tinhas nenhuma conta do GitHub ligada.");
  });

  test("vincular-admin stores the numeric ID, and saves nothing for unknown or invalid logins", async () => {
    const a = answers();
    expect(await a.admin(ANA, "@OctoCat")).toContain("ficou ligado ao GitHub [octocat]");
    expect(links.discordIdFor(583231)).toBe(ANA);

    expect(await a.admin(RUI, "nao-existe")).toContain("Nada foi guardado");
    expect(await a.admin(RUI, "nome inválido")).toContain("não é um login do GitHub válido");
    expect(links.get(RUI)).toBeUndefined();

    expect(await a.admin(RUI, "octocat")).toContain(`estava ligada a <@${ANA}>`);
  });
});
