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
bun run webhook:send # enviar um webhook do GitHub assinado ao bot local (ver docs/testes-manuais.md)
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

## Mais documentação

- [`docs/testes-manuais.md`](docs/testes-manuais.md): testes manuais de cada marco e onde cada critério de aceitação é verificado.
- [`docs/ci-cd.md`](docs/ci-cd.md): fluxo de branches, workflows do GitHub Actions e como correr a imagem Docker.
