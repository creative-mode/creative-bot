// Discord OAuth2 (scopes identify + connections) and the public GitHub users API (PLANO.md, section 6.4).
// `fetch` is injected so the parsing can be tested without the network.

const DISCORD_API = "https://discord.com/api/v10";
const GITHUB_API = "https://api.github.com";
const USER_AGENT = "creative-bot";

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface GithubAccount {
  id: number;
  login: string;
}

export interface Authorization {
  /** The Discord member who gave consent. */
  discordId: string;
  /** Their verified GitHub connection, if the profile has one. */
  github?: GithubAccount;
}

export interface DiscordOAuth {
  authorizeUrl(state: string): string;
  /** Exchanges the callback code and reads who authorised and their GitHub connection. */
  authorize(code: string): Promise<Authorization>;
}

export class OAuthError extends Error {}

export interface DiscordOAuthOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: Fetch;
}

interface Connection {
  type: string;
  id: string;
  name: string;
  verified?: boolean;
}

/** The verified GitHub connection. Discord gives the numeric GitHub user ID as a string. */
export function githubConnection(connections: Connection[]): GithubAccount | undefined {
  const github = connections.find((c) => c.type === "github" && c.verified !== false);
  if (!github) return undefined;
  if (!/^\d+$/.test(github.id)) {
    // CLAUDE.md, point 3: if this happens, the plan B (GitHub OAuth App) is needed.
    throw new OAuthError(`A ligação github do Discord não trouxe um ID numérico (formato inesperado).`);
  }
  return { id: Number(github.id), login: github.name };
}

export function createDiscordOAuth({ clientId, clientSecret, redirectUri, fetch = globalThis.fetch }: DiscordOAuthOptions): DiscordOAuth {
  async function json<T>(res: Response, what: string): Promise<T> {
    if (!res.ok) throw new OAuthError(`Discord respondeu ${res.status} ao ${what}.`);
    return (await res.json()) as T;
  }

  return {
    authorizeUrl(state) {
      const url = new URL("https://discord.com/oauth2/authorize");
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        scope: "identify connections",
        redirect_uri: redirectUri,
        state,
      }).toString();
      return url.toString();
    },

    async authorize(code) {
      const basic = `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
      const token = await json<{ access_token: string }>(
        await fetch(`${DISCORD_API}/oauth2/token`, {
          method: "POST",
          headers: { authorization: basic, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
        }),
        "trocar o código",
      );
      const auth = { authorization: `Bearer ${token.access_token}` };
      try {
        const me = await json<{ id: string }>(await fetch(`${DISCORD_API}/users/@me`, { headers: auth }), "ler o utilizador");
        const connections = await json<Connection[]>(await fetch(`${DISCORD_API}/users/@me/connections`, { headers: auth }), "ler as ligações");
        return { discordId: me.id, github: githubConnection(connections) };
      } finally {
        // The token is only needed once: revoke it (best effort).
        void fetch(`${DISCORD_API}/oauth2/token/revoke`, {
          method: "POST",
          headers: { authorization: basic, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: token.access_token, token_type_hint: "access_token" }),
        }).catch(() => undefined);
      }
    },
  };
}

export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** GitHub account by login (public API, no token). Undefined if it doesn't exist. */
export async function githubUserByLogin(login: string, fetch: Fetch = globalThis.fetch): Promise<GithubAccount | undefined> {
  if (!GITHUB_LOGIN.test(login)) return undefined;
  const res = await fetch(`${GITHUB_API}/users/${login}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": USER_AGENT },
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`GitHub respondeu ${res.status} ao procurar ${login}.`);
  const user = (await res.json()) as { id: number; login: string };
  return { id: user.id, login: user.login };
}
