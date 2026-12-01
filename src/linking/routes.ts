// GET /vincular/start and GET /vincular/callback: the web half of /vincular iniciar (PLANO.md, section 6.4).

import type { Routes } from "../server.ts";
import { log } from "../util/log.ts";
import type { GithubLinks } from "./links.ts";
import type { DiscordOAuth } from "./oauth.ts";
import type { OAuthStates } from "./states.ts";

export const START_PATH = "/vincular/start";
export const CALLBACK_PATH = "/vincular/callback";

export interface LinkingRoutesOptions {
  states: OAuthStates;
  links: GithubLinks;
  oauth: DiscordOAuth;
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Small self-contained page. `body` is trusted HTML; pass user data through `escape`. */
export function page(status: number, title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="pt">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escape(title)}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 4rem auto; padding: 0 1.25rem; color: #1f2328; }
  h1 { font-size: 1.4rem; }
  code { background: #eff1f3; padding: .1rem .3rem; border-radius: 4px; }
  @media (prefers-color-scheme: dark) { body { background: #0d1117; color: #e6edf3; } code { background: #262c36; } }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
${body}
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

const AGAIN = "<p>Volta ao Discord e usa <code>/vincular iniciar</code> para receber um link novo.</p>";

export const pages = {
  invalidState: () => page(400, "Link inválido ou expirado", `<p>Este link já foi usado, expirou (dura 10 minutos) ou não existe.</p>${AGAIN}`),
  cancelled: () => page(400, "Vínculo cancelado", `<p>Não autorizaste o acesso, por isso nada foi alterado.</p>${AGAIN}`),
  wrongAccount: () =>
    page(
      403,
      "Conta do Discord diferente",
      `<p>Autorizaste com uma conta do Discord diferente da que pediu o link. Por segurança, nada foi alterado.</p><p>Entra no browser com a mesma conta onde usaste o comando.</p>${AGAIN}`,
    ),
  noGithub: () =>
    page(
      400,
      "GitHub não ligado ao Discord",
      `<p>O teu perfil do Discord não tem uma conta do GitHub ligada.</p>
<ol>
<li>No Discord, abre <strong>Definições do utilizador</strong> → <strong>Ligações</strong>.</li>
<li>Escolhe <strong>GitHub</strong> e autoriza a tua conta.</li>
<li>Volta a usar <code>/vincular iniciar</code>.</li>
</ol>`,
    ),
  failed: () => page(502, "Não foi possível vincular", `<p>Houve um problema a falar com o Discord. Tenta outra vez daqui a pouco.</p>${AGAIN}`),
  linked: (login: string) =>
    page(200, "Conta vinculada", `<p>A tua conta do Discord está agora ligada ao GitHub <strong>${escape(login)}</strong>.</p><p>Já podes fechar esta página.</p>`),
};

export function linkingRoutes({ states, links, oauth }: LinkingRoutesOptions): Routes {
  return {
    [START_PATH]: {
      GET: (req) => {
        const state = new URL(req.url).searchParams.get("state") ?? "";
        if (!states.isValid(state)) return pages.invalidState();
        return Response.redirect(oauth.authorizeUrl(state), 302);
      },
    },

    [CALLBACK_PATH]: {
      GET: async (req) => {
        const params = new URL(req.url).searchParams;
        // The state is used up first, whatever comes next: it is single use.
        const owner = states.consume(params.get("state") ?? "");
        if (!owner) return pages.invalidState();
        if (params.get("error")) return pages.cancelled();
        const code = params.get("code");
        if (!code) return pages.invalidState();

        try {
          const { discordId, github } = await oauth.authorize(code);
          if (discordId !== owner) {
            log.warn(`Vincular: o link de ${owner} foi autorizado por outra conta (${discordId}); recusado.`);
            return pages.wrongAccount();
          }
          if (!github) return pages.noGithub();
          const replaced = links.link(owner, github.id, github.login);
          log.info(`Vincular: ${owner} ligado ao GitHub ${github.login} (${github.id})${replaced ? `, antes ligado a ${replaced}` : ""}.`);
          return pages.linked(github.login);
        } catch (error) {
          log.error("Vincular: falha no OAuth2 do Discord.", error);
          return pages.failed();
        }
      },
    },
  };
}
