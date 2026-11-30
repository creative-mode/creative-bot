# creative-bot

Bot de Discord por produto: PRs e issues do GitHub num canal por produto, moderação de conversas fora do tema e onboarding de novos membros.

A especificação completa está em [`PLANO.md`](PLANO.md). As regras de trabalho no repositório estão em [`CLAUDE.md`](CLAUDE.md).

## Requisitos

- [Bun](https://bun.com) 1.4.4 ou superior (a versão usada no CI e no `Dockerfile`).

## Comandos

```bash
bun install          # instalar dependências
bun run start        # arrancar o bot
bun run dev          # desenvolvimento, com recarga automática
bun run test         # testes
bun run typecheck    # verificação de tipos
bun run test:bots    # testes dos scripts de CI (Node)
```

## Configuração

### Arranque local

```bash
cp .env.example .env                                 # preencher tokens e segredos
cp config/config.example.json config/config.json     # preencher os IDs do servidor
bun run dev
```

No arranque, o bot valida o `.env` e o `config.json` e, se houver problemas, termina com a lista completa (por exemplo, `products[0].roleId: tem de ser um ID do Discord`). A base de dados SQLite é criada em `DATABASE_PATH` (por defeito, `data/bot.sqlite`). `GET /healthz` responde `200` com o estado da ligação ao Discord.

Em construção. Ainda faltam:

- descrição de cada variável de ambiente e de cada campo do `config.json`;
- intents e permissões do bot no Discord Developer Portal;
- configuração do webhook do GitHub.

### OAuth2 do `/vincular`

No [Discord Developer Portal](https://discord.com/developers/applications), na aplicação do bot:

1. Abrir **OAuth2** → **Redirects** e acrescentar `<PUBLIC_BASE_URL>/vincular/callback`, por exemplo `https://bot.exemplo.ao/vincular/callback`.
2. O endereço tem de coincidir **exactamente** com o que o bot envia: mesmo protocolo, mesmo domínio, sem `/` no fim. Se não coincidir, o Discord recusa o consentimento com `Invalid OAuth2 redirect_uri`.
3. Copiar o **Client ID** e o **Client Secret** para `DISCORD_CLIENT_ID` e `DISCORD_CLIENT_SECRET` no `.env`.

### Permissões dos canais de cada produto

O bot só atribui cargos. Quem decide o que cada membro vê são as permissões dos canais, que se configuram à mão no Discord:

1. Pôr os canais de cada produto numa categoria própria (por exemplo, «Produto X»).
2. Nas permissões da categoria:
   - `@everyone`: **Ver canal** negado;
   - cargo do produto (o `roleId` em `config.json`): **Ver canal** permitido.
3. Sincronizar as permissões dos canais com a categoria.
4. O canal de boas-vindas tem de ser visível ao cargo «Novo», para o membro conseguir fazer o onboarding.
5. No **Server Settings** → **Roles**, o cargo do bot tem de estar **acima** dos cargos «Novo», «Membro» e de todos os cargos de produto. Se não estiver, o Discord recusa a atribuição.

Para confirmar: com **View Server As Role** (em Server Settings → Roles), escolher só o cargo de um produto e verificar que aparecem apenas os canais desse produto.

## Testes manuais

Os critérios de aceitação que não são cobertos por testes automáticos ficam descritos aqui, marco a marco.

### Marco 1: gateway do Discord ligado 24 horas no Bun

Decide se o projecto fica no Bun (issue #8).

1. Arrancar o bot e guardar o log num ficheiro:

   ```bash
   bun run start 2>&1 | tee data/gateway-24h.log
   ```

2. Confirmar em `GET /healthz` que `discord` é `ready` e que `gateway.sessions` é `1`:

   ```bash
   curl -s localhost:3000/healthz
   ```

3. Forçar uma queda de rede de 1 a 2 minutos, por exemplo com `nmcli networking off` e depois `nmcli networking on` (ou desligando o Wi-Fi).
4. No log, esperar por `desligado` e `a reconectar`, seguidos de `retomado` ou `pronto (nova sessão)`. Em `/healthz`, `discord` volta a `ready` e `disconnects` sobe.
5. Deixar o bot ligado 24 horas sem mexer. No fim, `gateway.uptimeSeconds` tem de ser pelo menos `86400`, o processo não pode ter terminado e `discord` tem de estar `ready`.
6. Registar na issue o `/healthz` final e as linhas `Discord:` do log (`grep Discord: data/gateway-24h.log`).

Passa se o bot recuperar sozinho de todas as quedas. Se ficar preso em `connecting` ou o processo terminar, o projecto recua para Node (`PLANO.md`, secção 9).

## CI/CD

Fluxo: `issue → branch → PR para DEV → DEV → QUA → PRD`. `PRD` é a branch de release.

| Workflow | Quando corre | O que faz |
| --- | --- | --- |
| `ci.yml` | push e PR para `DEV`, `QUA`, `PRD` | `Typecheck` (tsc), `Tests` (bun test), `Bots scripts` (node --test) e `Docker build` |
| `pr-check.yml` | cada PR | Valida o nome da branch (`<tipo>/[<n.º issue>-]<descricao>`, ex.: `feature/23-login` ou `feature/login`) e o destino. Associar uma issue (`Closes #n` / `Refs #n`) é opcional; se a branch tiver número e o PR associar issues, o número tem de estar entre elas. PRs de funcionalidade vão para `DEV`; `hotfix/*` pode ir para `DEV` ou `QUA`; `PRD` só aceita `QUA`. |
| `close-issues.yml` | PR integrado em `DEV` | Fecha as issues da descrição com `Closes`/`Fixes`/`Resolves #n` e deixa um comentário com o PR. O GitHub só o faz sozinho em merges na branch por defeito (`PRD`). `Refs #n` não fecha. |
| `promote-qua-prd.yml` | push em `QUA`, fim do CI em `QUA`, revisões | Mantém aberto o PR "Promoção QUA → PRD" e faz o merge quando os checks estão verdes, sem conflitos nem pedidos de alterações. A aprovação de outro colaborador é opcional (`MIN_APPROVALS`, por defeito `0`). |
| `publish.yml` | push em `PRD` (ou manual) | Constrói e publica a imagem em `ghcr.io/creative-mode/creative-bot` (`latest` + sha curto). |
| `dependency-audit.yml` | dia 1 de cada mês (ou manual) | `bun audit`, sem bloquear. |

Configuração no GitHub:

- Settings → Actions → General → activar "Allow GitHub Actions to create and approve pull requests", **ou** criar o secret `PROMOTE_TOKEN` (PAT com scope `repo`).
- Proteger `DEV`, `QUA` e `PRD` exigindo os checks `Typecheck`, `Tests`, `Bots scripts`, `Docker build` e `Verificar branch, destino e issue`.

Correr a imagem:

```bash
docker run -d --env-file .env \
  -v creative-bot-data:/app/data \
  -v "$PWD/config/config.json:/app/config/config.json:ro" \
  -p 3000:3000 ghcr.io/creative-mode/creative-bot:latest
```

Deploy no servidor fica fora deste repositório.
