# Testes manuais

Os critérios de aceitação que não são cobertos por testes automáticos ficam descritos aqui, marco a marco (`PLANO.md`, secção 9). A configuração de que cada teste precisa está no [README](../README.md#configuração).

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

## Marco 1: gateway do Discord ligado 24 horas no Bun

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

## Marco 2: webhook do GitHub em local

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

## Marco 3: `/vincular`

Pré-requisitos: o redirect `<PUBLIC_BASE_URL>/vincular/callback` registado no Developer Portal e uma conta do GitHub ligada ao perfil do Discord (Definições do utilizador → Ligações).

1. Arrancar o bot. O log mostra `Discord: 3 comandos registados no servidor.`
2. No Discord, `/vincular iniciar`: a resposta só é visível para quem a pediu e traz um link.
3. Abrir o link e autorizar. A página mostra «Conta vinculada» com o login do GitHub. Isto confirma que a ligação `github` do Discord traz o ID numérico (ponto 3 do `CLAUDE.md`); se não trouxer, o log mostra `formato inesperado`.
4. Abrir o mesmo link outra vez: «Link inválido ou expirado».
5. `/vincular ver` mostra a conta. Enviar um webhook de uma PR cujo autor seja essa conta: «Quem fez» passa a `@membro` em vez do link para o perfil.
6. `/desvincular` e `/vincular ver`: já não há conta ligada.
7. Com um administrador, `/vincular-admin` com um login que exista (fica ligado) e com um que não exista (erro, nada guardado).

## Marco 4: onboarding

Pré-requisitos:

- cargos «Novo», «Membro» e um por produto, com os IDs em `onboarding.newMemberRoleId`, `onboarding.memberRoleId` e `products[].roleId`;
- o canal de boas-vindas em `onboarding.welcomeChannelId`;
- as permissões de [«Permissões dos canais de cada produto»](../README.md#permissões-dos-canais-de-cada-produto) aplicadas, e o bot com **Gerir cargos**, com o seu cargo acima dos outros;
- uma segunda conta do Discord para entrar no servidor.

1. Entrar no servidor com a segunda conta. Recebe o cargo «Novo», e no canal de boas-vindas aparece o painel com a menção, as regras, o menu de produtos e o botão «Aceito as regras».
2. Com outra conta, mexer no menu ou no botão desse painel: resposta «Este painel é de outro membro», visível só para quem clicou.
3. Com a conta nova, carregar em «Aceito as regras» sem escolher nada: pede pelo menos um produto.
4. Escolher um produto: o painel mantém a escolha marcada. Reiniciar o bot e confirmar que o painel continua a funcionar.
5. Carregar em «Aceito as regras». O painel passa a uma mensagem final sem menu nem botão, e a conta fica com o cargo do produto e «Membro», sem «Novo».
6. Com a conta nova, confirmar que só aparecem os canais do produto escolhido.

## Marco 5: moderação em ensaio

Pré-requisitos: `CLASSIFIER_*` no `.env`, um canal vigiado com a sua `purpose` e um canal de log em `moderation.logChannelId`.

1. `bun run classifier:try`: os exemplos «fora» devem sair `FORA` e os outros `no tema`, incluindo a tentativa de injecção do último exemplo.
2. Arrancar o bot. O log mostra `Moderação em modo de ensaio` com os modelos.
3. No canal vigiado, com uma conta sem cargo de moderação, escrever algo claramente fora do tema. Aparece `[ENSAIO] teria avisado …` no canal de log; no canal vigiado o bot não responde.
4. Repetir dentro de `strikeCooldownSeconds`: nada novo no log (cooldown). Depois do cooldown, a linha diz `teria aplicado timeout`, e à terceira `teria aberto um cartão`.
5. Escrever uma mensagem no tema e uma curta: nada no canal de log.
6. Trocar `CLASSIFIER_API_KEY` por uma chave inválida e escrever fora do tema: o log da consola mostra `tratada como no tema` e nada aparece no canal de log.

## Marco 5: moderação a sério (`dryRun: false`)

Pré-requisitos: os do ensaio, `moderation.dryRun: false`, o bot com **Moderar membros** e **Banir membros** e o cargo acima do da conta de teste, e uma conta de teste sem cargo de moderação. Para ir mais depressa, baixar `strikeCooldownSeconds` (por exemplo, para 10).

1. Com a conta de teste, escrever fora do tema no canal vigiado: o bot responde com o aviso e a finalidade do canal; o canal de log mostra `Avisei …`.
2. Outra vez, depois do cooldown: timeout de `timeoutMinutes` e segundo aviso.
3. Depois do timeout acabar, outra vez: aparece o cartão no canal de log, com ping ao cargo de moderação, o histórico com três strikes e os três botões.
4. Outra vez: novo timeout e o histórico do cartão passa a quatro strikes, sem cartão novo.
5. Com uma conta sem cargo de moderação nem **Banir membros**, carregar em **Banir**: resposta «Só moderadores…», visível só para quem clicou, e nada acontece.
6. Com um moderador, carregar em **Perdoar**: o cartão perde os botões e mostra a decisão. Uma nova mensagem fora do tema volta ao aviso (strike 1).
7. Repetir até ao cartão e carregar em **Timeout 24h** (o membro fica em timeout 24 horas) ou em **Banir** (o membro é banido; desbanir em Definições do servidor → Banimentos).
