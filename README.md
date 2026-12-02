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
bun run webhook:send # enviar um webhook do GitHub assinado ao bot local (ver «Testes manuais»)
bun run classifier:try # correr o classificador real sobre mensagens de exemplo (ver «Moderação»)
```

## Configuração

### Arranque local

```bash
cp .env.example .env                                 # preencher tokens e segredos
cp config/config.example.json config/config.json     # preencher os IDs do servidor
bun run dev
```

No arranque, o bot valida o `.env` e o `config.json` e, se houver problemas, termina com a lista completa (por exemplo, `products[0].roleId: tem de ser um ID do Discord`). A base de dados SQLite é criada em `DATABASE_PATH` (por defeito, `data/bot.sqlite`). `GET /healthz` responde `200` com o estado da ligação ao Discord.

Ordem sugerida para um servidor novo:

1. [Aplicação no Discord Developer Portal](#aplicação-no-discord-developer-portal): token, intents e convite do bot.
2. [Cargos e canais](#permissões-dos-canais-de-cada-produto) no servidor, e os IDs no `config.json`.
3. [OAuth2 do `/vincular`](#oauth2-do-vincular).
4. [Webhook do GitHub](#webhook-do-github) em cada repositório.
5. [Moderação](#moderação-fora-do-tema), primeiro em ensaio.

### Variáveis de ambiente (`.env`)

| Variável | Obrigatória | O que é |
| --- | --- | --- |
| `DISCORD_TOKEN` | sim | Token do bot: Developer Portal → **Bot** → **Reset Token**. |
| `DISCORD_CLIENT_ID` | sim | ID numérico da aplicação (**OAuth2** → **Client ID**). |
| `DISCORD_CLIENT_SECRET` | sim | **OAuth2** → **Client Secret**. Usado no `/vincular`. |
| `PUBLIC_BASE_URL` | sim | URL público do bot, sem `/` no fim, por exemplo `https://bot.exemplo.ao`. Base do redirect do OAuth2 e do webhook do GitHub. |
| `GITHUB_WEBHOOK_SECRET` | sim | Segredo partilhado com o webhook do GitHub. Gerar com `openssl rand -hex 32`. |
| `CLASSIFIER_BASE_URL` | não | API compatível com a da OpenAI, por exemplo `https://openrouter.ai/api/v1`. |
| `CLASSIFIER_API_KEY` | não | Chave do fornecedor do classificador. |
| `CLASSIFIER_MODEL` | não | Modelo ou modelos (separados por vírgula, tentados por ordem). Sem os três `CLASSIFIER_*`, a moderação fica desligada. |
| `PORT` | não | Porta HTTP. Por defeito `3000`. |
| `CONFIG_PATH` | não | Caminho do `config.json`. Por defeito `config/config.json`. |
| `DATABASE_PATH` | não | Ficheiro SQLite. Por defeito `data/bot.sqlite`. |

O `.env` nunca vai para o git. Se um segredo ficar exposto (num log, num ecrã partilhado, numa conversa), gerar um novo: **Reset Token** e **Reset Secret** no Developer Portal, novo segredo no webhook do GitHub, nova chave no fornecedor do classificador.

### `config/config.json`

Os IDs do Discord copiam-se com o **Modo de programador** activo (Definições do utilizador → Avançado), clicando com o botão direito no servidor, canal ou cargo → **Copiar ID**. Vão sempre entre aspas, como texto.

| Campo | O que é |
| --- | --- |
| `guildId` | ID do servidor. |
| `products[].id` | Identificador curto do produto: minúsculas, dígitos e hífens. |
| `products[].name` | Nome mostrado no menu do onboarding. |
| `products[].roleId` | Cargo dado a quem escolhe o produto no onboarding. |
| `products[].repos` | Repositórios do GitHub do produto, `org/repo`. Cada repositório só pode pertencer a um produto. |
| `products[].githubChannelId` | Canal onde aparecem as PRs e as issues desses repositórios. |
| `products[].watchedChannels[]` | Canais vigiados pela moderação: `channelId` e `purpose` (o que se discute no canal). Pode ficar vazio. |
| `moderation.dryRun` | `true` (por defeito): ensaio, só escreve no canal de log. `false`: avisos, timeouts e cartões a sério. |
| `moderation.logChannelId` | Canal só para moderadores, onde vão o ensaio, os registos e os cartões. |
| `moderation.moderatorRoleId` | Cargo de moderação: é ignorado pela moderação, pode usar os botões dos cartões e recebe o ping dos cartões. |
| `moderation.timeoutMinutes` | Duração do timeout automático. Por defeito `10` (máximo 40320, 28 dias). |
| `moderation.strikeWindowDays` | Janela em que os strikes contam. Por defeito `14`. |
| `moderation.strikeCooldownSeconds` | Tempo mínimo entre dois strikes da mesma pessoa. Por defeito `90`. |
| `moderation.minConfidence` | Confiança mínima (0 a 1) para contar um strike. Por defeito `0.8`. |
| `moderation.minMessageLength` | Mensagens mais curtas não são classificadas. Por defeito `15`. |
| `moderation.contextMessages` | Mensagens anteriores enviadas como contexto (0 a 50). Por defeito `5`. |
| `onboarding.welcomeChannelId` | Canal de boas-vindas, onde aparece o painel de cada membro novo. |
| `onboarding.newMemberRoleId` | Cargo «Novo», dado à entrada. |
| `onboarding.memberRoleId` | Cargo «Membro», dado no fim do onboarding. |
| `onboarding.rules` | Regras mostradas no painel, uma por linha. |

Os campos de `moderation` com valor por defeito podem ficar de fora.

**Aviso nas regras.** Se houver canais vigiados, as regras do servidor (`onboarding.rules` e, se existir, o canal de regras) têm de dizer que as mensagens desses canais são analisadas por um modelo de IA externo. O `config.example.json` já traz essa regra: manter, e nomear o fornecedor se quiserem ser mais claros (por exemplo, «…analisadas automaticamente pelo OpenRouter…»).

### Aplicação no Discord Developer Portal

Em [discord.com/developers/applications](https://discord.com/developers/applications):

1. **New Application**. Copiar o **Application ID** para `DISCORD_CLIENT_ID`.
2. **Bot** → **Reset Token** e copiar para `DISCORD_TOKEN`. Desligar **Public Bot**, para só vocês poderem convidá-lo.
3. Em **Bot** → **Privileged Gateway Intents**, activar:
   - **Server Members Intent**: entradas de membros novos (onboarding);
   - **Message Content Intent**: ler o texto das mensagens dos canais vigiados (moderação).

   Sem estas intents o bot não liga: o arranque falha com `Used disallowed intents`.
4. Convidar o bot para o servidor com este link, trocando `<CLIENT_ID>`:

   ```
   https://discord.com/oauth2/authorize?client_id=<CLIENT_ID>&scope=bot+applications.commands&permissions=1374658055172
   ```

   O link pede só as permissões de que o bot precisa:

   | Permissão | Para quê |
   | --- | --- |
   | Ver canais, Enviar mensagens, Inserir links | Mensagens de PRs e issues, painel do onboarding, avisos e cartões. |
   | Enviar mensagens em threads | Avisos em threads dos canais vigiados. |
   | Ler o histórico de mensagens | Contexto da moderação e respostas a mensagens. |
   | Gerir cargos | Cargos «Novo», «Membro» e de produto. |
   | Moderar membros | Timeouts. |
   | Banir membros | Só o botão **Banir** do cartão, depois do clique de um moderador. |

5. No servidor, em **Definições do servidor** → **Cargos**:
   - arrastar o cargo do bot para **acima** de «Novo», «Membro», dos cargos de produto e dos cargos dos membros que podem ser moderados;
   - no cargo de moderação, activar **Permitir que qualquer pessoa @mencione este cargo**, para o ping do cartão notificar.
6. O canal de log tem de ser visível só para moderadores, e o bot tem de o ver e escrever nele. O mesmo vale para os canais privados de produto: se o bot não tiver o cargo do produto, dar-lhe acesso na categoria.

### Webhook do GitHub

Em cada repositório listado em `products[].repos` (ou uma vez na organização), em **Settings** → **Webhooks** → **Add webhook**:

1. **Payload URL**: `<PUBLIC_BASE_URL>/webhooks/github`, por exemplo `https://bot.exemplo.ao/webhooks/github`.
2. **Content type**: `application/json`.
3. **Secret**: o mesmo valor de `GITHUB_WEBHOOK_SECRET` no `.env`. Gerar com `openssl rand -hex 32`.
4. **Which events**: «Let me select individual events» → **Issues**, **Pull requests** e **Pull request reviews**.

O GitHub envia logo um `ping`; em **Recent Deliveries** deve aparecer `200`. As restantes entregas recebem `202`; um `401` quer dizer que o segredo não coincide. Repositórios que não estejam em `config.json` são ignorados.

Se uma entrega falhar no bot, o **Redeliver** do GitHub volta a processá-la. Uma entrega já processada não é repetida.

### OAuth2 do `/vincular`

No [Discord Developer Portal](https://discord.com/developers/applications), na aplicação do bot:

1. Abrir **OAuth2** → **Redirects** e acrescentar `<PUBLIC_BASE_URL>/vincular/callback`, por exemplo `https://bot.exemplo.ao/vincular/callback`.
2. O endereço tem de coincidir **exactamente** com o que o bot envia: mesmo protocolo, mesmo domínio, sem `/` no fim. Se não coincidir, o Discord recusa o consentimento com `Invalid OAuth2 redirect_uri`.
3. Copiar o **Client ID** e o **Client Secret** para `DISCORD_CLIENT_ID` e `DISCORD_CLIENT_SECRET` no `.env`.

Para testar em local, com `PUBLIC_BASE_URL=http://localhost:3000`, acrescentar também `http://localhost:3000/vincular/callback`. O Discord aceita vários redirects.

Comandos (registados no servidor do `guildId` a cada arranque):

| Comando | Quem | O que faz |
| --- | --- | --- |
| `/vincular iniciar` | todos | Link pessoal, de uso único e válido 10 minutos, para ligar a conta do GitHub do perfil do Discord. |
| `/vincular ver` | todos | Mostra a conta do GitHub ligada. |
| `/desvincular` | todos | Desliga a conta do GitHub. |
| `/vincular-admin utilizador login` | administradores | Liga um membro a um login do GitHub sem OAuth, para quem não tem o GitHub ligado ao perfil. |

O link só funciona para a conta do Discord que o pediu: se for aberto e autorizado por outra conta, o bot recusa e não guarda nada.

### Moderação fora do tema

O classificador usa o SDK `openai`, por isso funciona com qualquer API compatível. No `.env`:

| Variável | Exemplo |
| --- | --- |
| `CLASSIFIER_BASE_URL` | `https://openrouter.ai/api/v1` (OpenRouter) ou `https://router.huggingface.co/v1` (Hugging Face) |
| `CLASSIFIER_API_KEY` | chave do fornecedor |
| `CLASSIFIER_MODEL` | ID do modelo no fornecedor; vários separados por vírgula são tentados por ordem |

Sem as três, a moderação fica desligada e o arranque avisa. No `config.json`:

- `products[].watchedChannels[]`: canais vigiados e a `purpose` de cada um. A `purpose` é o que mais pesa na decisão: dizer o que se discute no canal (por exemplo, «Automação de processos do Produto X: fluxos, integrações, gatilhos, erros, dúvidas de configuração e de uso»), não só o nome do produto. As threads seguem a `purpose` do canal-pai.
- `moderation.logChannelId`: canal (só para moderadores) onde o ensaio escreve.
- `moderation.minConfidence`, `minMessageLength`, `contextMessages`, `strikeCooldownSeconds`: afinação.

O bot ignora bots, moderadores (cargo `moderation.moderatorRoleId` ou **Gerir mensagens**) e mensagens curtas. Precisa de **Ler o histórico de mensagens** nos canais vigiados, para o contexto.

**Escalada** (strikes dos últimos `strikeWindowDays`, um por mensagem fora do tema, com `strikeCooldownSeconds` entre eles):

| Strike | O que o bot faz |
| --- | --- |
| 1 | Responde à mensagem com um aviso e a finalidade do canal. |
| 2 | Timeout de `timeoutMinutes` e novo aviso. |
| 3 ou mais | Cartão no canal de log com o histórico e links para as mensagens, ping ao cargo de moderação e botões **Banir**, **Timeout 24h** e **Perdoar**. Se já houver um cartão pendente, aplica outro timeout e actualiza o histórico do cartão, sem criar um novo. |

O bot **nunca bane sozinho**. Só quem tem **Banir membros** ou o cargo de moderação pode usar os botões, e cada cartão só é decidido uma vez. **Perdoar** apaga os strikes da pessoa, que volta a começar pelo aviso. Os avisos e timeouts também ficam registados no canal de log.

Para os timeouts e o ban, o bot precisa de **Moderar membros** e **Banir membros**, e o seu cargo tem de estar acima dos membros moderados. Se o Discord recusar um timeout, o canal de log diz porquê.

**Modo de ensaio** (`moderation.dryRun: true`, o valor por defeito): o bot só escreve no canal de log o que teria feito, por exemplo `[ENSAIO] teria avisado @x em #canal (strike 1, confiança 0,95, relacionamentos): …`. Não responde no canal, não aplica timeout e não cria cartões, e os strikes ficam com `dry_run = 1` e não contam quando a moderação passa a real. Casos fora do tema abaixo de `minConfidence` só aparecem no log da consola, para ajudar a calibrar. Depois de alguns dias em ensaio e de afinar as `purpose` e o `minConfidence`, mudar para `dryRun: false`: o arranque avisa `Moderação ACTIVA`.

Para afinar a `purpose` e o `minConfidence` antes de ligar o bot, `bun run classifier:try` corre o classificador real sobre `test/fixtures/moderation/samples.json` (ou outro ficheiro no mesmo formato) e mostra o veredicto, a confiança e o motivo de cada mensagem. Cada mensagem é uma chamada à API.

Privacidade: as mensagens dos canais vigiados vão para o fornecedor do classificador. Vários fornecedores de modelos gratuitos guardam os prompts ou treinam com eles: confirmar a política do modelo escolhido e avisar nas regras do servidor (ver «Aviso nas regras» em [`config/config.json`](#configconfigjson)).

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

Onde cada critério de aceitação (`PLANO.md`, secção 10) é verificado:

| Critério | Testes automáticos | Teste manual |
| --- | --- | --- |
| PR com 2 reviewers: uma mensagem no canal certo e um ping por reviewer | `test/github.handlers.test.ts` | Marco 2 |
| Fechar ou fazer merge edita a mesma mensagem e responde-lhe | `test/github.handlers.test.ts` | Marco 2 |
| Assinatura inválida dá 401; entregas repetidas não duplicam; *Redeliver* volta a processar uma falha | `test/github.webhook.test.ts` | Marco 2 |
| Em ensaio, só o canal de log; fora do ensaio, aviso → timeout → cartão | `test/moderation.test.ts` | Marco 5 (ensaio e a sério) |
| Nenhum ban sem clique de um moderador autorizado | `test/moderation.test.ts` | Marco 5 (a sério), passo 5 |
| Um membro novo conclui o onboarding e só vê os canais dos produtos escolhidos | `test/onboarding.test.ts` | Marco 4 (a visibilidade só se verifica no Discord) |
| `/vincular iniciar` liga uma conta e as menções passam a `<@id>` | `test/linking.test.ts`, `test/github.handlers.test.ts` | Marco 3 |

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

### Marco 2: webhook do GitHub em local

Com o bot a correr (`bun run dev`), o script `webhook:send` assina um payload de exemplo com `GITHUB_WEBHOOK_SECRET` e envia-o para `/webhooks/github`:

```bash
bun run webhook:send pull_request test/fixtures/github/pull_request.opened.json                 # 202 Accepted
bun run webhook:send pull_request test/fixtures/github/pull_request.opened.json --delivery d-1  # 202 Accepted
bun run webhook:send pull_request test/fixtures/github/pull_request.opened.json --delivery d-1  # 202 Duplicate delivery
bun run webhook:send issues test/fixtures/github/issues.opened.json --repo outro/repo           # 202 Ignored repository
GITHUB_WEBHOOK_SECRET=errado bun run webhook:send issues test/fixtures/github/issues.opened.json # 401 Invalid signature
```

Os payloads usam `creative-mode/produto-x`; para outro repositório do `config.json`, passar `--repo dono/repo`. `--url` muda o endereço do bot (por defeito, `http://localhost:$PORT`).

Mensagens no canal do produto (`githubChannelId`), com o bot ligado ao Discord:

```bash
F=test/fixtures/github
bun run webhook:send pull_request $F/pull_request.opened.json                  # 1 mensagem com a PR
bun run webhook:send pull_request $F/pull_request.review_requested.json        # resposta com o pedido de review
bun run webhook:send pull_request_review $F/pull_request_review.submitted.json # resposta «aprovou»
bun run webhook:send pull_request $F/pull_request.closed.json                  # a mensagem passa a «Merged» + resposta
bun run webhook:send issues $F/issues.opened.json                              # 1 mensagem com a issue
```

Verificar:

- há **uma** mensagem por PR e por issue; os eventos seguintes editam-na e respondem-lhe;
- o pedido de review só notifica o reviewer se ele estiver vinculado (`github_links`); quem não está vinculado aparece como link para o perfil e não é notificado;
- apagar a mensagem da PR no Discord e reenviar `pull_request.closed.json`: o bot envia uma mensagem nova.

### Marco 3: `/vincular`

Pré-requisitos: o redirect `<PUBLIC_BASE_URL>/vincular/callback` registado no Developer Portal e uma conta do GitHub ligada ao perfil do Discord (Definições do utilizador → Ligações).

1. Arrancar o bot. O log mostra `Discord: 3 comandos registados no servidor.`
2. No Discord, `/vincular iniciar`: a resposta só é visível para quem a pediu e traz um link.
3. Abrir o link e autorizar. A página mostra «Conta vinculada» com o login do GitHub. Isto confirma que a ligação `github` do Discord traz o ID numérico (ponto 3 do `CLAUDE.md`); se não trouxer, o log mostra `formato inesperado`.
4. Abrir o mesmo link outra vez: «Link inválido ou expirado».
5. `/vincular ver` mostra a conta. Enviar um webhook de uma PR cujo autor seja essa conta: «Quem fez» passa a `@membro` em vez do link para o perfil.
6. `/desvincular` e `/vincular ver`: já não há conta ligada.
7. Com um administrador, `/vincular-admin` com um login que exista (fica ligado) e com um que não exista (erro, nada guardado).

### Marco 4: onboarding

Pré-requisitos:

- cargos «Novo», «Membro» e um por produto, com os IDs em `onboarding.newMemberRoleId`, `onboarding.memberRoleId` e `products[].roleId`;
- o canal de boas-vindas em `onboarding.welcomeChannelId`;
- as permissões de «Permissões dos canais de cada produto» aplicadas, e o bot com **Gerir cargos**, com o seu cargo acima dos outros;
- uma segunda conta do Discord para entrar no servidor.

1. Entrar no servidor com a segunda conta. Recebe o cargo «Novo», e no canal de boas-vindas aparece o painel com a menção, as regras, o menu de produtos e o botão «Aceito as regras».
2. Com outra conta, mexer no menu ou no botão desse painel: resposta «Este painel é de outro membro», visível só para quem clicou.
3. Com a conta nova, carregar em «Aceito as regras» sem escolher nada: pede pelo menos um produto.
4. Escolher um produto: o painel mantém a escolha marcada. Reiniciar o bot e confirmar que o painel continua a funcionar.
5. Carregar em «Aceito as regras». O painel passa a uma mensagem final sem menu nem botão, e a conta fica com o cargo do produto e «Membro», sem «Novo».
6. Com a conta nova, confirmar que só aparecem os canais do produto escolhido.

### Marco 5: moderação em ensaio

Pré-requisitos: `CLASSIFIER_*` no `.env`, um canal vigiado com a sua `purpose` e um canal de log em `moderation.logChannelId`.

1. `bun run classifier:try`: os exemplos «fora» devem sair `FORA` e os outros `no tema`, incluindo a tentativa de injecção do último exemplo.
2. Arrancar o bot. O log mostra `Moderação em modo de ensaio` com os modelos.
3. No canal vigiado, com uma conta sem cargo de moderação, escrever algo claramente fora do tema. Aparece `[ENSAIO] teria avisado …` no canal de log; no canal vigiado o bot não responde.
4. Repetir dentro de `strikeCooldownSeconds`: nada novo no log (cooldown). Depois do cooldown, a linha diz `teria aplicado timeout`, e à terceira `teria aberto um cartão`.
5. Escrever uma mensagem no tema e uma curta: nada no canal de log.
6. Trocar `CLASSIFIER_API_KEY` por uma chave inválida e escrever fora do tema: o log da consola mostra `tratada como no tema` e nada aparece no canal de log.

### Marco 5: moderação a sério (`dryRun: false`)

Pré-requisitos: os do ensaio, `moderation.dryRun: false`, o bot com **Moderar membros** e **Banir membros** e o cargo acima do da conta de teste, e uma conta de teste sem cargo de moderação. Para ir mais depressa, baixar `strikeCooldownSeconds` (por exemplo, para 10).

1. Com a conta de teste, escrever fora do tema no canal vigiado: o bot responde com o aviso e a finalidade do canal; o canal de log mostra `Avisei …`.
2. Outra vez, depois do cooldown: timeout de `timeoutMinutes` e segundo aviso.
3. Depois do timeout acabar, outra vez: aparece o cartão no canal de log, com ping ao cargo de moderação, o histórico com três strikes e os três botões.
4. Outra vez: novo timeout e o histórico do cartão passa a quatro strikes, sem cartão novo.
5. Com uma conta sem cargo de moderação nem **Banir membros**, carregar em **Banir**: resposta «Só moderadores…», visível só para quem clicou, e nada acontece.
6. Com um moderador, carregar em **Perdoar**: o cartão perde os botões e mostra a decisão. Uma nova mensagem fora do tema volta ao aviso (strike 1).
7. Repetir até ao cartão e carregar em **Timeout 24h** (o membro fica em timeout 24 horas) ou em **Banir** (o membro é banido; desbanir em Definições do servidor → Banimentos).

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
