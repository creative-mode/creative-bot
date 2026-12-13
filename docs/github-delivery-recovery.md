# Recuperação de entregas GitHub

Execute uma só réplica do bot por base SQLite em armazenamento persistente. A fila segue a ordem de aceitação local por repositório, tipo e número. Eventos de revisão partilham a chave do PR. Uma entrega parada bloqueia as seguintes da mesma entidade. O worker continua a processar outros PRs e issues.

Para identificar entregas paradas e o efeito a reconciliar, consulte a base em modo de leitura.

```sql
SELECT d.id, d.entity_key, d.failed, e.operation, e.state, e.reason,
       e.channel_id, e.target_id, e.marker, e.remote_id
FROM deliveries AS d
LEFT JOIN github_discord_effects AS e ON e.delivery_id = d.id
WHERE d.status = 'processing'
ORDER BY d.rowid;
```

Use Redeliver no GitHub para o ID da primeira entrega parada. O webhook autenticado volta a pôr essa entrega à disposição do worker. Para um efeito já tentado, o worker só consulta o Discord e confirma quando encontra a marca na mensagem do próprio bot, no canal registado. Uma edição exige correspondência no ID registado. Quando o histórico está indisponível ou a evidência é inconclusiva, o efeito fica indeterminado e a fila daquela entidade continua parada. Preserve a base e o journal para investigação. A janela do nonce tem duração imprecisa e a reconciliação depende da evidência positiva.

A migração recupera a chave a partir do payload guardado e preserva tentativas e falhas. Uma linha antiga sem payload ou com identidade inválida aparece com chave nula. Enquanto a identidade for desconhecida, essa linha não pode bloquear uma entidade específica. O Redeliver autenticado de uma linha sem payload fornece os dados que faltam. Uma entrega anterior ao journal pode ter causado um efeito impossível de identificar localmente. Esta recuperação não oferece garantia de execução única no Discord.
