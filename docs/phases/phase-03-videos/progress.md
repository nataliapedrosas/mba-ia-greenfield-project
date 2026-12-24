# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 16/16 completed

### SI-03.1 — Dependencies e Configuration Namespaces
- **Status:** completed
- **Tests:** 7/7 passing (env.validation.integration-spec.ts); suíte completa 147/147 (npm test) e 52/52 (npm run test:e2e); tsc e lint sem erro
- **Observations:**
  - Desvio do plano: `overrides` em `package.json` (`typeorm.ioredis` → `$ioredis`). O `typeorm` 0.3.x declara `ioredis@^5` como peer opcional e o plano pede `ioredis` 6.1.1; o projeto não usa o cache Redis do TypeORM.
  - Ajuste de falha preexistente, não relacionada ao SI: o `beforeAll` de `openapi-export.integration-spec.ts` estourava o timeout fixo de 30s (também no HEAD anterior ao SI). Passou para 60s, o mesmo valor da correção de `feature/fix-test-timeouts`; a lógica do teste não mudou. Commit separado.
  - `STORAGE_ACCESS_KEY` e `STORAGE_SECRET_KEY` são obrigatórias: cada ambiente precisa acrescentá-las ao `.env` (ver `.env.example`).
  - `npm install` reportou 106 vulnerabilidades (4 críticas), sem comparação com o estado anterior; `npm audit fix` não foi executado.

### SI-03.2 — Infra: Redis, MinIO, Worker e FFmpeg no Docker
- **Status:** completed
- **Tests:** 1/1 passing (worker.module.spec.ts); suíte completa 148/148 (npm test) e 52/52 (npm run test:e2e); tsc, lint e build sem erro
- **Observations:**
  - FFmpeg/ffprobe instalados: 5.1.9-0+deb12u1 (registrado no log de build).
  - Sem desvio das ações técnicas. Detalhe não especificado no plano: `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` vêm de `STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY` do `.env` (mesmos defaults do `.env.example`); o Redis não publica porta no host.
  - O worker leva cerca de 3 min entre o start do container e o log de conexão com o Redis (`ts-node` sobre o bind mount no Windows; causa provável, não medida). Nesse intervalo o container aparece como `Up` sem estar pronto.
  - `start:worker` (`node dist/worker`): o build gera `dist/worker.js`, mas o script não foi executado.

### SI-03.3 — Video Entity e Migration
- **Status:** completed
- **Tests:** 10/10 passing (video.entity.integration-spec.ts e migrations.integration-spec.ts); suíte completa 156/156 (npm test) e 52/52 (npm run test:e2e); tsc e lint sem erro
- **Observations:**
  - Desvio da rule `nestjs-entities` ("definir os dois lados da relação"): só `Video → Channel`, como descrevem o plano e o Data Model. Um `@OneToMany` em `Channel` exigiria `Video` em toda lista de entidades que inclui `Channel` e um `forFeature([Video])` na aplicação, que ainda não tem módulo de vídeos.
  - Além do previsto no plano: em `cleanAllTables`, o `DELETE FROM "videos"` é condicional (`to_regclass`), porque suítes com `synchronize` sem `Video` podem rodar antes de a tabela existir (banco novo). Conferido com `src/channels/entities` num banco vazio temporário.
  - Cada ambiente precisa rodar `npm run migration:run` para criar `videos` (os E2E dependem disso).
  - `id` tem `DEFAULT uuid_generate_v4()` (padrão de `@PrimaryGeneratedColumn('uuid')`); a aplicação pode informar o valor antes do insert, como pede o Data Model.

### SI-03.4 — Storage Module
- **Status:** completed
- **Tests:** 16/16 passing (storage.service.integration-spec.ts e storage.module.spec.ts); suíte completa 172/172 (npm test) e 52/52 (npm run test:e2e); tsc e lint sem erro
- **Observations:**
  - Nomes confirmados no MinIO: `NoSuchUpload`, `InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`.
  - Diferença do MinIO: `AbortMultipartUpload` de um multipart já abortado ou concluído responde 204, não `NoSuchUpload`. O serviço ainda traduz o erro (para o S3), mas quem chama não pode usar o abort para detectar multipart inexistente; `listParts` e `completeMultipartUpload` detectam.
  - `headObject` devolve `null` para qualquer `NotFound`; como o `HEAD` não tem corpo, um bucket inexistente também vira `null`.
  - Além do previsto no plano: `storage.constants.ts`, `storage.errors.ts` e `storage.types.ts`; `uploadFile` usa `PutObjectCommand`, que não está na lista de comandos de `library-refs.md`.
  - As validades das URLs são parâmetro do chamador (`expiresInSeconds`). `listParts` lê uma única página (96 partes no máximo, como em TD-02).
  - `StorageModule` ainda não é importado pela aplicação; entra com o módulo de vídeos (SI-03.6).

### SI-03.5 — Queue e Producer
- **Status:** completed
- **Tests:** 6/6 passing (video-queue.service.integration-spec.ts e video-queue.module.spec.ts); suíte completa 178/178 (npm test) e 52/52 (npm run test:e2e); tsc e lint sem erro
- **Observations:**
  - Além do previsto no plano: `video-queue.module.ts` (`registerQueue`, provê e exporta `VideoQueueService`, importado em `AppModule`) e seu teste de compilação; `video-queue.errors.ts` e `video-queue.types.ts`; `config/bull.config.ts`, com as opções raiz do BullMQ compartilhadas entre `AppModule`, `WorkerModule` e testes (mesmo Redis e prefixo).
  - `WorkerModule` passou a usar `bullRootOptions` e a constante `VIDEO_PROCESSING_QUEUE`; o `nestjs-worker` não foi reiniciado após a mudança.
  - O job travado gera `VideoJobLockedError` (erro do módulo); a exceção de domínio `VIDEO_JOB_LOCKED` fica para SI-03.6/SI-03.12. Como pede o plano, qualquer falha do `remove()` vira esse erro (a original fica em `cause`).
  - A aplicação agora abre conexão com o Redis no bootstrap.

### SI-03.6 — Início do Upload e Pré-cadastro do Rascunho
- **Status:** completed
- **Tests:** 17 unitários (public-id.util, pg-errors.util, videos.service), 43 na rodada de integração/módulo (videos.service.integration-spec, videos.module.spec, suítes de channels) e 19/19 no E2E `videos-upload.e2e-spec.ts`; suíte completa 202/202 (npm test) e 71/71 (npm run test:e2e); tsc e lint sem erro
- **Observations:**
  - Pendência da rule `nestjs-entities` resolvida (aberta no SI-03.3): `Channel` agora tem `@OneToMany(() => Video, (video) => video.channel)` e `Video.channel` aponta para `channel.videos`. Sem mudança de schema (lado inverso), sem migration; coberto por teste de integração em `channel.entity.integration-spec.ts`. Consequência: toda lista de entidades de teste que inclui `Channel` passou a incluir `Video` (10 specs ajustados).
  - Além do previsto no plano: `videos.constants.ts`, `dto/create-video-response.dto.ts` (response DTO com `@ApiProperty`), `src/common/database/pg-errors.util.ts` (+ spec) com a detecção de violação de unicidade por coluna. `ChannelsService` mantém sua cópia privada da mesma função; unificar fica como tarefa à parte (fora do escopo).
  - `VideosModule` importa `StorageModule`, `VideoQueueModule`, `ChannelsModule` e `ConfigModule.forFeature(storageConfig)`; a fila ainda não é usada pelo `VideosService` (entra no SI-03.8). `VideoQueueModule` segue também em `AppModule`.
  - `startUpload` sem canal para o usuário lança `Error` simples (500): o catálogo de erros não prevê o caso e todo usuário recebe canal no registro.
  - Falha do `abortMultipartUpload` na compensação é só logada, para não esconder o erro original do insert; a nova tentativa de `public_id` tem limite de 5 tentativas.
  - As sete exceções do Error Catalog foram adicionadas a `domain.exception.ts`; nenhuma é lançada ainda neste SI (as rotas que as usam são dos SI-03.7 em diante); `VIDEO_JOB_LOCKED` converte o `VideoJobLockedError` do SI-03.5 no SI-03.12.
  - O E2E cobre também o 429 na 101ª requisição (além da 11ª ainda atendida, exigida pelo plano).
  - A suíte completa chegou a ser interrompida uma vez pelo sistema por pouca memória (processo morto, não falha de teste); foi refeita sem sobreposição. `npm run lint` roda com `--fix` e terminou depois do `tsc`; a verificação final do `tsc` precede essa passagem do lint.
  - `nestjs-worker` não reiniciado: nada que o worker usa foi alterado (`bull.config`, `queue.config`, constantes da fila).

### SI-03.7 — Retomada do Upload
- **Status:** completed
- **Tests:** 27 unitários em videos.service.spec.ts (14 novos); 7 de integração em videos.service.integration-spec.ts (4 novos, Postgres e MinIO reais, com upload real de uma parte pela URL assinada); 41/41 no E2E videos-upload.e2e-spec.ts (22 novos); suíte completa 222/222 (npm test) e 93/93 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Além do previsto no plano: teste de integração do serviço (o plano lista só unit e E2E para este SI, mas o pedido exigiu integração com Postgres e MinIO reais); `dto/upload-parts-response.dto.ts` (response DTOs com `@ApiProperty`); `src/test/put-presigned-part.ts`, helper compartilhado de integração e E2E; constantes `UPLOAD_MAX_PART_NUMBER` e `UPLOAD_PART_URL_EXPIRES_IN_SECONDS` em `videos.constants.ts`.
  - O override de `STORAGE_PUBLIC_ENDPOINT` para `http://minio:9000` em `test/setup-env.ts` (IC-5) funciona: nos testes a URL assinada já sai com `minio:9000`, alcançável de dentro do container. Uma versão anterior deste SI contornava a rede no helper por suposição de que a URL saía com `localhost:9000`; isso não foi medido e estava errado. O helper `src/test/put-presigned-part.ts` agora faz o PUT direto na URL assinada.
  - `findOwnedByPublicId` é público no `VideosService` para o `reprocess` (SI-03.12) reutilizar; a restrição ao dono é feita na consulta (`channel.user_id`), então vídeo de outro usuário e inexistente são indistinguíveis (404), inclusive quando não está em `draft`.
  - `ListParts` só é chamado em `draft`; qualquer erro que não seja `MultipartUploadNotFoundError` propaga sem virar 410.
  - `openapi.json` não foi regenerado: o export do contrato é do SI-03.16. As rotas já têm os decorators do OpenAPI.
  - O `prettier --write` rodado na pasta `videos` alterou só o fim de linha de `video.entity.ts`; o arquivo foi restaurado com `git checkout`.

### SI-03.8 — Conclusão do Upload
- **Status:** completed
- **Tests:** 43 unitários em videos.service.spec.ts (16 novos); 12 de integração em videos.service.integration-spec.ts (5 novos, Postgres, MinIO e Redis reais); 67/67 no E2E videos-upload.e2e-spec.ts (26 novos); suíte completa 243/243 (npm test) e 119/119 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Sem desvio das ações técnicas. Além do previsto no plano: `dto/complete-upload-response.dto.ts`; testes de integração de chamadas simultâneas, falha no `enqueue` e divergência de tamanho; `etag` incorreto, chamadas simultâneas e falha no `enqueue` também no E2E.
  - A falha no `enqueue` é simulada com `jest.spyOn` no `VideoQueueService`; o restante usa a infra real.
  - ADV-2: o vídeo em `error` cai no ramo "fora de `draft`" e responde 202 com `status: "error"`, sem tocar storage nem fila. ADV-5: não há `ListParts`; `NoSuchUpload` do `CompleteMultipartUpload` segue para o `HeadObject`.
  - **Pendência para o SI-03.11:** como o `enqueue` acontece antes do commit, o worker pode pegar o job enquanto o vídeo ainda aparece como `draft`. Se apenas ignorar vídeo fora de `processing`, o job é concluído e removido e o vídeo fica preso em `processing`. O consumer precisa ler a linha com lock (espera o commit) ou tratar `draft` como tentativa a repetir.
  - **Risco não medido:** com o Redis fora, a documentação do BullMQ diz que o `add` espera a reconexão em vez de falhar; a requisição ficaria presa com o lock da linha e uma conexão do banco. A config atual (`bull.config.ts`) não define `enableOfflineQueue: false` para o produtor. **Tarefa separada, antes do fechamento:** avaliar essa opção no produtor (ainda não testada). Tratar junto com o timeout do cliente S3 (SI-03.9). **Resolvida a parte do Redis** (ver "Tarefa separada — Redis indisponível no produtor", no fim); o timeout do S3 continua pendente.
  - Correção no E2E: `storage.clear()` do throttler deixava os timers ativos, e um timer órfão derrubava testes com `TypeError` quando a suíte passava de 60s; o spec agora cancela os timers antes de limpar. `test/auth.e2e-spec.ts` usa o mesmo padrão e não foi alterado. **Tarefa separada, antes do fechamento:** aplicar lá a mesma correção. **Resolvida** (ver "Tarefa separada — Timers do throttler nos E2E", no fim).
  - A primeira execução isolada do E2E estourou o timeout de 60s no `beforeAll` (nenhum teste rodou); a repetição, sem mudança, passou. Causa provável, não medida: cache frio do `ts-jest`.
  - `openapi.json` não foi regenerado (SI-03.16).

### SI-03.9 — Cancelamento do Upload
- **Status:** completed
- **Tests:** 52 unitários em videos.service.spec.ts (9 novos); 17 de integração em videos.service.integration-spec.ts (5 novos, Postgres, MinIO e Redis reais); 75/75 no E2E videos-upload.e2e-spec.ts (8 novos); suíte completa 257/257 (npm test) e 127/127 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Sem desvio das ações técnicas. Além do previsto no plano: testes de integração, incluindo os dois sentidos da concorrência com a conclusão; `VideosService.lockVideo`, extraído de `completeUpload` para as duas operações usarem o mesmo lock.
  - O registro é removido por último: se o storage falhar, o vídeo continua `draft` (já sem multipart, então `part-urls` e `parts` respondem 410) e repetir o `DELETE` conclui a limpeza.
  - O ramo `NoSuchUpload` do abort só é exercitado no unitário: o MinIO responde 204 para multipart inexistente (ver SI-03.4). Não foi verificado contra um S3 real.
  - **Risco não medido:** o lock da linha e uma conexão do banco ficam presos durante o abort e o `deleteObject`; o cliente S3 não define timeout próprio. **Tarefa separada, antes do fechamento** (junto com a do Redis, do SI-03.8): definir timeout no cliente S3, para um storage travado não prender o lock e a conexão do banco.
  - O lint falhou na primeira passagem (4 `no-unsafe-*` no spec de integração, por `.bind()` devolver `any`). Depois da correção, foram repetidos o spec de integração (17/17), o lint e o tsc; as suítes completas rodaram antes dela.
  - `nestjs-worker` não reiniciado: nada que o worker usa foi alterado. `openapi.json` não foi regenerado (SI-03.16).

### SI-03.10 — Media Processing Service
- **Status:** completed
- **Tests:** 57/57 passing (media.service.spec.ts e media.service.integration-spec.ts, com ffmpeg/ffprobe reais do container); suíte completa 314/314 (npm test) e 127/127 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Decisões do usuário para casos que o plano não descrevia: (1) sem duração no cabeçalho (WebM gravado em streaming), ela é calculada pelos timestamps dos pacotes, lendo o arquivo inteiro; (2) `width`/`height` são os valores exibidos (trocados com rotação de 90°/270°); (3) MOV com codecs aceitos é aceito como MP4 (**limitação conhecida**, como a do MKV).
  - Sem desvio das ações técnicas. Além do previsto no plano: `media.constants.ts`, `media.errors.ts` (os permanentes trazem `failureCode`) e `media.types.ts`; `-protocol_whitelist file`, para um arquivo disfarçado de vídeo não abrir endereços de rede (coberto por teste).
  - Thumbnail: se a janela não produzir frame, tenta o frame central e depois o keyframe anterior a ele (`-noaccurate_seek`), o único que funciona em vídeo de 1 frame.
  - Arquivo sem stream de vídeo é `INVALID_MEDIA`; imagem (ex.: PNG), que o `ffprobe` lê como vídeo, é `UNSUPPORTED_MEDIA_FORMAT`. Disco cheio foi medido à parte (`/dev/full`: código 1, `No space left on device`, transitório); no teste é simulado.
  - **Riscos não medidos:** a thumbnail decodifica de 10% a 90% do vídeo, então o tempo cresce com a duração; o filtro `thumbnail` guarda 30 frames em resolução original (estimativa de ~370 MB em 4K); os processos não têm timeout. **Resolvido em parte** o custo de decodificação da thumbnail (ver "Tarefa separada — Thumbnail de vídeos longos", no fim); o timeout foi definido no SI-03.11.
  - `width`/`height` não consideram pixel não quadrado (SAR).
  - **Para o SI-03.11:** não há módulo de media (o plano não pede); registrar `MediaService` como provider no `WorkerModule` e passar a `generateThumbnail` a duração vinda do `probe`. Os erros do serviço trazem detalhe técnico (stderr), só para log.
  - `nestjs-worker` não reiniciado: ele ainda não usa o serviço.

### SI-03.11 — Video Worker
- **Status:** completed
- **Tests:** 15 unitários (video.processor.spec.ts), 9 de integração (video.processor.integration-spec.ts, com Redis, MinIO, Postgres e ffmpeg reais), 2 novos de timeout em media.service.integration-spec.ts e worker.module.spec.ts; suíte completa 340/340 (npm test) e 127/127 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Decisão do usuário (o plano não descrevia processo travado): limite fixo de 10 min para o ffprobe e 60 min para o ffmpeg (`MEDIA_PROCESS_TIMEOUT_MS`), com SIGKILL; o estouro é falha transitória. Valores estimados, não medidos. O teste unitário do SI-03.10 que fixava as opções do `spawn` foi ajustado.
  - Pendência do SI-03.8 resolvida pela leitura com lock da linha, que espera o commit da API. Coberta por teste de integração que falha sem o lock (conferido removendo-o temporariamente).
  - Sem desvio das ações técnicas. Além do previsto no plano: `config/typeorm.config.ts` (opções do TypeORM compartilhadas entre `AppModule` e `WorkerModule`), `video-processing.constants.ts` (mensagens sanitizadas de `failure_message`), `videoThumbnailKey`.
  - Critério "o worker do Compose leva o upload a `ready`" conferido com um script temporário (removido) que chamou o `VideosService` real, não por HTTP. "A API não consome jobs" vale por construção (`VideoProcessor` só no `WorkerModule`), sem teste próprio.
  - Job estagnado: coberto só no unitário (handler `failed`) e pela leitura do código do BullMQ 6.9.0; não foi provocado um estágio real.
  - O lint falhou na primeira passagem (4 `no-unsafe-*` no spec de integração novo, por `.bind()` devolver `any`). Depois da correção foram repetidos esse spec (9/9), o lint e o tsc; as suítes completas rodaram antes dela.
  - A primeira execução da suíte completa foi encerrada pelo sistema por pouca memória; o jest que sobrou no container foi encerrado e a suíte refeita.
  - `nestjs-worker` reiniciado: conectou ao Redis sem erro, cerca de 4 min depois do start.
  - **Risco:** o vídeo fica em `processing` se o banco estiver fora quando o handler `failed` gravar o erro, ou se o worker morrer antes disso; não há reconciliação, e o `reprocess` só aceita `error`.
  - **Risco:** se o processo do worker for morto no meio de um job (inclui restart), o diretório temporário fica no `/tmp` do container, sem limpeza na subida.
  - **Risco:** se o commit da API falhar depois do `enqueue` e a nova chamada chegar antes de o worker concluir o job ignorado, o BullMQ descarta o segundo `add` e o vídeo fica em `processing`. Janela de milissegundos, não testada.
  - **Risco não medido:** arquivos próximos de 10GB não foram processados (tempo, memória, disco e os limites de timeout). O download do storage continua sem timeout: a **tarefa separada** do cliente S3 (SI-03.9) agora também protege a fila do worker.

### SI-03.12 — Reprocessamento
- **Status:** completed
- **Tests:** 63 unitários em videos.service.spec.ts (11 novos); 87/87 no E2E videos-upload.e2e-spec.ts (12 novos, Postgres, MinIO e Redis reais); suíte completa 351/351 (npm test) e 139/139 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Sem desvio das ações técnicas. Além do previsto no plano: teste E2E de duas chamadas simultâneas (202 e 409); constante `PERMANENT_FAILURE_CODES` em `videos.constants.ts`.
  - A resposta reutiliza `CompleteUploadResponseDto` (mesmo formato `{ id, title, status }`); no OpenAPI, o schema aparece com esse nome.
  - `failure_code` e `failure_message` permanecem gravados enquanto o vídeo volta a `processing` (o Data Model só os anula em `ready`).
  - O job travado do E2E é real: um `Worker` sem processador faz `getNextJob` e mantém o lock.
  - **Risco não medido:** o `headObject` e o `requeue` rodam com o lock da linha e uma conexão do banco presos; valem as **tarefas separadas** de timeout do cliente S3 (SI-03.9) e do Redis no produtor (SI-03.8, já resolvida).
  - Segue o risco do SI-03.11: um vídeo preso em `processing` não é recuperável pelo `reprocess`, que só aceita `error`.
  - A primeira execução do `npm test` completo foi encerrada pelo Claude Code por pouca memória no host; o jest que sobrou no container foi encerrado e a suíte refeita. A execução que passou levou cerca de 83 min (causa provável, não medida: pouca memória).
  - `nestjs-worker` reiniciado (ele importa `videos.constants.ts`): conectou ao Redis sem erro, cerca de 4,5 min depois do start.
  - `openapi.json` não foi regenerado (SI-03.16).

### SI-03.13 — Autenticação Opcional
- **Status:** completed
- **Tests:** 14/14 em jwt-auth.guard.spec.ts (9 novos); suíte completa 360/360 em 38 suítes (npm test, somado de 7 partes por pasta) e 139/139 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Sem desvio das ações técnicas. Header `Authorization` presente mas vazio conta como "com header" e responde 401. `@Public()` tem precedência quando aparece junto de `@OptionalAuth()`.
  - Nenhuma rota usa `@OptionalAuth()` ainda: o comportamento por HTTP (critérios de aceite em rota real) só será exercitado no E2E do SI-03.14.
  - **Para o SI-03.14:** em requisição anônima `request.user` é `undefined`, mas `@CurrentUser()` segue tipado como `JwtPayload`, então o compilador não acusa o acesso sem checagem.
  - A execução única do `npm test` foi encerrada pelo Claude Code por pouca memória; o jest que sobrou no container foi encerrado e a suíte foi rodada em partes.
  - `nestjs-worker` não reiniciado: ele não importa o `AuthModule`.

### SI-03.14 — Recurso do Vídeo
- **Status:** completed
- **Tests:** 82 unitários em videos.service.spec.ts (19 novos); 21/21 no E2E `videos-playback.e2e-spec.ts` (novo; Postgres, MinIO e ffmpeg reais); suíte completa 379/379 em 38 suítes (npm test, somado de 5 partes por pasta) e 165/165 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Sem desvio das ações técnicas. Além do previsto no plano: constante `THUMBNAIL_URL_EXPIRES_IN_SECONDS`; `toVideoResponse` no arquivo do DTO; no OpenAPI, `@ApiSecurity({})` junto de `@ApiBearerAuth` marca o token como opcional (repetir no SI-03.15).
  - Pendência do SI-03.13 resolvida: `@CurrentUser()` devolve `JwtPayload | undefined` e a rota tipa o parâmetro assim. O TypeScript não obriga a anotação: em rota com `@OptionalAuth()` ela precisa ser declarada à mão.
  - O usuário anônimo é descartado antes da consulta de canal: o TypeORM 0.3 ignora `undefined` em `where`, e a busca devolveria um canal qualquer.
  - `thumbnailUrl` expõe o UUID interno no caminho, porque a chave do objeto definida em TD-03/TD-06 é `videos/{videoId}/thumbnail.jpg`.
  - A execução única do `npm test` foi encerrada pelo Claude Code por pouca memória; o jest que sobrou no container foi encerrado e a suíte foi rodada em partes, conferidas com `jest --listTests` (38, sem repetição).
  - `nestjs-worker` não reiniciado: `videos.constants.ts` só ganhou uma constante que o worker não usa.
  - `openapi.json` não foi regenerado (SI-03.16).
  - Correção antes do commit: ID com byte nulo (`%00`) respondia 500 nas seis rotas de vídeo com `{id}` (o PostgreSQL recusa o byte em texto). Agora responde o 404 `VIDEO_NOT_FOUND` de ID inexistente; as duas consultas por `public_id` passaram a usar `VideosService.findByPublicId`, sem mudança de contrato. 7 testes E2E novos (2 em `videos-playback`, 5 em `videos-upload`, agora 92/92). Depois da correção foram repetidos `src/videos` (116/116), o E2E completo, o lint e o tsc; o restante do `npm test` não (os 379 são de antes dela). O SI-03.15 deve usar o mesmo método em `stream` e `download`.
  - **Risco não testado:** `title` com byte nulo em `POST /videos` provavelmente também responde 500; o DTO não o recusa. **Resolvido** (ver "Tarefa separada — Byte nulo no corpo das rotas de vídeo", no fim).

### SI-03.15 — Streaming e Download
- **Status:** completed
- **Tests:** 12 unitários em content-disposition.util.spec.ts, 98 em videos.service.spec.ts (16 novos) e 51/51 no E2E `videos-playback.e2e-spec.ts` (30 novos; Postgres e MinIO reais); suíte completa 407/407 em 39 suítes (npm test, somado de 5 partes por pasta) e 195/195 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Sem desvio das ações técnicas. Além do previsto no plano: testes unitários do serviço; `dto/media-url-response.dto.ts`; constantes `STREAM_URL_EXPIRES_IN_SECONDS` e `DOWNLOAD_URL_EXPIRES_IN_SECONDS`.
  - A regra de acesso do SI-03.14 saiu de `getVideo` para `VideosService.findVisibleByPublicId`, usada também por `stream` e `download`, que exigem `ready` em seguida. O comportamento de `GET /videos/{id}` não mudou.
  - A API não confere se o original existe no storage antes de assinar: um vídeo `ready` sem objeto responde 200 e a URL falha no storage.
  - `Range` e download testados com 256 KB de bytes aleatórios e URL em `minio:9000`; não testados pelo host (`localhost:9000`), por navegador (CORS) nem com arquivo grande.
  - A primeira execução do `npm run test:e2e` completo foi encerrada pelo Claude Code por pouca memória; o jest que sobrou no container foi encerrado e a suíte refeita.
  - `nestjs-worker` não reiniciado: `videos.constants.ts` só ganhou constantes que o worker não usa.
  - `openapi.json` não foi regenerado (SI-03.16).

### SI-03.16 — OpenAPI, Fluxo Completo e Documentação
- **Status:** completed
- **Tests:** 19/19 em swagger.e2e-spec.ts (13 novos) e 1/1 em videos-flow.e2e-spec.ts (novo; API e `WorkerModule` no próprio teste, com Postgres, Redis, MinIO e ffmpeg reais); suíte completa 407/407 em 39 suítes (npm test, somado de 5 partes por pasta, conferidas com `jest --listTests`) e 209/209 (npm run test:e2e); lint e tsc sem erro
- **Observations:**
  - Decisão do usuário: o `openapi:export` usa `ts-node`, que não aplica o plugin do Swagger, e os corpos de requisição saíam vazios. Os DTOs de requisição de vídeo ganharam `@ApiProperty` explícito. Isso diverge de `.claude/rules/nestjs-dtos.md`, que manda confiar no plugin.
  - **Tarefa separada:** os DTOs de requisição das Fases 01/02 continuam com `properties: {}` no `openapi.json`. Corrigir o export (ou anotar os DTOs) e ajustar a rule. A rule foi ajustada (ver "Tarefa separada — Rules alinhadas ao código", no fim); os DTOs das Fases 01/02 continuam pendentes.
  - As rotas e os schemas das Fases 01 e 02 não mudaram no `openapi.json` (diff só com inserções).
  - Além do previsto no plano: as descrições das respostas de erro de vídeo citam o código do Error Catalog.
  - No `README.md`, as seções de setup, execução e testes do boilerplate foram substituídas. O passo a passo não foi executado em um clone limpo; RustFS e as configurações de lifecycle e CORS do S3 não foram testados.
  - A primeira execução do `npm run test:e2e` completo foi encerrada pelo Claude Code por pouca memória; o jest que sobrou no container foi encerrado e a suíte refeita.
  - `npm run build` não foi executado neste SI.
  - `nestjs-worker` não reiniciado: nada que o worker usa foi alterado.

### Tarefa separada — Redis indisponível no produtor (SI-03.8 e SI-03.12)
- **Status:** completed
- **Tests:** 186 unitários e de integração em `src/videos`, `src/common` e `src/config`; 212/212 E2E nos 7 arquivos (`npm run test:e2e` executado em 3 lotes); lint e tsc sem erro. A suíte completa de unit e integração fica para o fechamento
- **Observations:**
  - Reproduzido antes da correção: com o Redis inacessível desde o boot, `upload/complete` ficava pendente com a linha bloqueada e uma sessão `idle in transaction`; `enableOfflineQueue: false` sozinho não resolvia esse caso.
  - Solução: `enableOfflineQueue: false` só no produtor (`bullProducerQueueOptions`; a conexão do Worker não mudou) e um prazo de 5s por requisição no `VideoQueueService`, que espera a conexão antes de enviar qualquer comando. Falha de conexão ou prazo vira 503 `VIDEO_QUEUE_UNAVAILABLE`, com o erro original no log. Plano, Swagger e `openapi.json` atualizados.
  - Tempos medidos no E2E (`complete` / `reprocess`): nunca conectou 5139 / 5105 ms; conexão caiu 153 / 100 ms; Redis sem responder 5036 / 5025 ms.
  - Desvio: `enableOfflineQueue: false` fazia o `queue.close()` falhar com o Redis desconectado (o `QUIT` é rejeitado) e o processo não encerrava. O `VideoQueueService` encerra o client no `onModuleDestroy` antes do fechamento.
  - **Limitação conhecida:** se o Redis travar (ou a conexão cair) depois de receber o comando, ele ainda pode ser aplicado depois do 503. O worker ignora vídeo que não está em `processing`; há uma janela estreita, não testada, em que uma nova tentativa coincide com esse job antigo (mesmo `jobId`) e o vídeo fica preso em `processing`.
  - O prazo cobre só a fila; as chamadas ao storage na mesma requisição ficaram sem timeout nesta tarefa (resolvido depois, ver "Tarefa separada — Timeout do cliente S3").
  - `nestjs-worker` não reiniciado: o comportamento dele não mudou.

### Tarefa separada — Timeout do cliente S3 (SI-03.9)
- **Status:** completed (resolve a pendência registrada no SI-03.9 e citada nos SIs 03.11 e 03.12)
- **Tests:** 310 unitários e de integração em `src/storage`, `src/common`, `src/test`, `src/videos` e `src/video-processing`; 215/215 E2E nos 8 arquivos (`npm run test:e2e` executado em lotes); lint e tsc sem erro. A suíte completa de unit e integração fica para o fechamento
- **Observations:**
  - Reproduzido antes da correção, com um storage que aceita a conexão e não responde: `upload/complete`, `DELETE` e `reprocess` ficavam pendentes com a linha bloqueada e uma sessão `idle in transaction`; no worker, o job seguia `active` sem falhar (o BullMQ renova o lock) e a fila parava.
  - Solução: `connectionTimeout` de 3s e `socketTimeout` de 30s no cliente; prazo por operação com `abortSignal` (10s; 60s no envio da thumbnail; 120s no `completeMultipartUpload`, em um cliente próprio com uma só tentativa). O download não tem prazo total. Timeout, prazo, falha de conexão e 5xx viram 503 `STORAGE_UNAVAILABLE`, com o erro original no log. Plano, Swagger e `openapi.json` atualizados.
  - Tempos medidos no E2E, com os prazos reduzidos a um décimo (conexão 500ms): storage mudo, 1,0s nas rotas de 10s e 12,1s no `complete`; porta fechada, de 0,13 a 0,25s. No worker, com inatividade de 1s: 20,8s (sem resposta) e 12,4s (parado no meio do corpo) até `PROCESSING_RETRIES_EXHAUSTED`.
  - Desvio: anotação de tipo em `presign`. O `ts-node` (export do OpenAPI e worker em desenvolvimento) deixou de inferir os tipos de `getSignedUrl` depois da mudança, embora o `tsc` passasse.
  - **Limitação conhecida:** em um S3 real, se o `complete` passar de 120s e o cliente repetir com a conclusão ainda em andamento, pode receber 410 `UPLOAD_EXPIRED` indevido (o vídeo continua `draft`, e uma chamada posterior se recupera pelo `HeadObject`). Não testado em S3 real.
  - **Limitação conhecida:** os prazos não foram medidos com arquivo grande; são estimativas. Com o storage mudo, o `complete` segura o lock da linha e uma conexão do banco por até 120s.
  - O `completeMultipartUpload` não é mais repetido pelo SDK: um 5xx passageiro chega ao cliente como 503.
  - `nestjs-worker` não reiniciado: ele passa a usar os novos limites só depois de `docker compose restart nestjs-worker`.

### Tarefa separada — Byte nulo no corpo das rotas de vídeo (SI-03.14)
- **Status:** completed
- **Tests:** 133 unitários e 36 de integração em `src/videos`; 97/97 em `videos-upload.e2e-spec.ts` (5 novos); 70/70 em `videos-playback` e `swagger`; 7/7 em `videos-queue-unavailable`, `videos-storage-unavailable` e `videos-flow`; `npm run lint` e `tsc` sem erro. A suíte completa fica para o fechamento
- **Observations:**
  - Reproduzido antes da correção: `title` em `POST /videos` respondia 500 (o PostgreSQL recusa o byte), depois de abrir e abortar o multipart, sem criar o vídeo. `parts[].etag` em `upload/complete` também respondia 500 (o storage devolve `MalformedXML`).
  - Solução: `@NotContains('\0')` nos dois campos; 400 `VALIDATION_ERROR` antes de banco e storage. Contrato e `openapi.json` sem mudança. A regra foi acrescentada depois à tabela "Validation Rules — Video DTOs" do plano, como revisão posterior aos SIs.
  - `mimeType` já respondia 400 (`IsIn`); `partNumbers`, `partNumber` e `sizeBytes` são numéricos.
  - Fases 01/02: nenhum caso encontrado, só por leitura do código (tokens viram hash SHA-256 e senhas, argon2) e por `isEmail` do `class-validator`, que recusou cinco variações com byte nulo. As rotas não foram testadas por HTTP.

### Tarefa separada — Timers do throttler nos E2E (SI-03.8)
- **Status:** completed
- **Tests:** 45/45 em `auth.e2e-spec.ts` (45/45 antes da mudança) e 3/3 em `videos-storage-unavailable.e2e-spec.ts`; `npm run lint` e `tsc` sem erro. A suíte completa fica para o fechamento
- **Observations:**
  - Erro reproduzido isolado, com o `@nestjs/throttler` 6.5.0 instalado (TTL de 100ms): só `storage.clear()` deixa o timer, que lança `TypeError`; com `onApplicationShutdown()` antes, não. No auth E2E era um risco latente, sem falha observada: o timer leva 60s, a soma dos tempos dos testes foi de 13,6s (sem os hooks) e o `app.close()` de cada `describe` cancela os pendentes.
  - Mesma solução dos E2E de vídeos. Em `videos-storage-unavailable.e2e-spec.ts`, o `clear()` do `beforeAll` não tinha timer a cancelar (nenhuma requisição antes); foi ajustado só por consistência.
  - Fora do escopo: `.claude/rules/nestjs-testing.md` e `auth-jwt.md` ainda orientam usar só `storage.clear()`. **Resolvida** (ver "Tarefa separada — Rules alinhadas ao código", no fim).

### Tarefa separada — Rules alinhadas ao código (SI-03.8 e SI-03.16)
- **Status:** completed
- **Tests:** não se aplica (só documentação; nenhum teste, lint ou `tsc` executado)
- **Observations:**
  - `nestjs-dtos.md`: novos DTOs de requisição usam `@ApiProperty` explícito, porque o `openapi:export` (`ts-node`) não aplica o plugin do Swagger. Os de `src/auth/dto` continuam sem anotação (pendência do SI-03.16).
  - `nestjs-testing.md` e `auth-jwt.md`: cancelar os timers do throttler com `onApplicationShutdown()` antes de `storage.clear()`.
  - Nenhuma cópia das orientações antigas em `CLAUDE.md`, `AGENTS.md`, `.agents/`, `.codex/` ou `.claude/skills`.
  - **Contradições encontradas e não corrigidas:**
    - `videos.module.spec.ts` e `worker.module.spec.ts` abrem conexão com o banco, e `nestjs-project/CLAUDE.md` exige o sufixo `integration-spec` nesse caso. **Resolvida** (ver "Tarefa separada — Ajustes de convenção", no fim).
    - `nestjs-controllers.md` descreve só `@Public()` como exceção à autenticação; não menciona `@OptionalAuth()`. **Resolvida** (ver "Tarefa separada — Ajustes de convenção", no fim).
    - `nestjs-controllers.md` pede 201 em `POST`; as rotas de vídeo usam também 200 e 202. **Resolvida** (ver "Tarefa separada — Ajustes de convenção", no fim).
    - `nestjs-common-conventions.md` proíbe Promise sem `await`; `VideoQueueService.onModuleInit` faz isso de propósito.
    - `nestjs-services.md` exige `throw` em todo `catch` de requisição; `abortUploadAfterFailure` só loga (o erro original é relançado por quem chama).

### Tarefa separada — Ajustes de convenção (fechamento da Fase 03)
- **Status:** completed
- **Tests:** 1/1 em `videos.module.integration-spec.ts` e 1/1 em `worker.module.integration-spec.ts`, um por vez (`--runInBand`); ESLint sem `--fix` nos dois arquivos e `tsc` sem erro; `jest --listTests` mostra os dois nomes novos e nenhum antigo. A suíte completa fica para o fechamento
- **Observations:**
  - `videos.module.spec.ts` e `worker.module.spec.ts` renomeados para `*.integration-spec.ts` (`git mv`); no do worker, só o comentário mudou. O plano foi atualizado; o histórico dos SIs mantém os nomes antigos.
  - `nestjs-controllers.md`: documentado `@OptionalAuth()` e ajustada a regra de status (201, 200 e 202 em `POST`; 204 em qualquer rota de sucesso sem corpo de resposta).
  - **Desvio mantido:** `auth.module.spec.ts`, `users.module.spec.ts` e `channels.module.spec.ts` (Fase 02) têm o mesmo desvio de sufixo; são do repositório base e não foram alterados.
  - **Divergência mantida:** o guia `.claude/skills/testing-guide-nestjs-project` classifica o teste de compilação de módulo como unitário (`*.module.spec.ts`), o que diverge de `nestjs-project/CLAUDE.md` quando o teste abre conexão com o banco. O guia não foi alterado porque é do repositório base; vale o `CLAUDE.md`.

### Tarefa separada — Documentação de IA atualizada (fechamento da Fase 03)
- **Status:** completed
- **Tests:** não se aplica (só documentação; nenhum teste, lint ou `tsc` executado)
- **Observations:**
  - `CLAUDE.md` e `AGENTS.md` da raiz: fila (Redis + BullMQ), papel da API e do cliente no upload, estado do `next-frontend` e ponteiro para a seção de vídeos.
  - `nestjs-project/CLAUDE.md` e `AGENTS.md`: serviços do Compose, verificações de prontidão, comandos do worker, `setup-env.ts`, pontos de entrada e a seção "Videos Module (Phase 03)".
  - `software-arch.mermaid`: tecnologia da fila e relações com o storage; a do frontend está marcada como planejada, porque ainda não há tela de vídeo.
  - Conteúdo conferido por leitura do código; os comandos documentados não foram executados.
  - Ajuste após revisão: na raiz e no diagrama, o que é planejado (interface de vídeo, comentários, likes e demais fases futuras, conforme `docs/project-plan.md`) ficou separado do que existe; `npm test` descrito como unitários e de integração.

### Tarefa separada — README da Fase 03 e `MAIL_FROM` no `.env.example`
- **Status:** completed
- **Tests:** não se aplica (documentação e `.env.example`; nenhum teste, lint ou `tsc` executado). `docker compose --env-file .env.example config --quiet` sem erro
- **Observations:**
  - `README.md` da raiz: arquitetura, como rodar o backend, funcionalidades da Fase 03, estrutura, fases, stack e a seção "Ferramentas de IA". O histórico Codex/Claude Code foi informado pelo usuário.
  - `nestjs-project/.env.example`: `MAIL_FROM` inteiro entre aspas simples, com o mesmo conteúdo; antes a linha quebrava a leitura do arquivo pelo Docker Compose.
  - Conteúdo conferido por leitura do código; o passo a passo do README não foi executado.
  - Ajustes posteriores no `README.md`: instruções de `next-frontend/.env.local` no lugar do `.env.example` inexistente, `whiteboard.svg`, link do Figma "sem padrão" e nome da raiz na árvore.

### Tarefa separada — Thumbnail de vídeos longos (SI-03.10)
- **Status:** completed
- **Tests:** 33/33 em media.service.spec.ts, 28/28 em media.service.integration-spec.ts (2 novos) e 9/9 em video.processor.integration-spec.ts; ESLint nos arquivos alterados e tsc sem erro. A suíte completa não foi executada
- **Observations:**
  - Problema: no teste manual com um MP4 de 9.901.814.952 bytes (25min52s, 1080p, 50 Mbps), o worker ficou de 5 a 6 minutos decodificando de 10% a 90% do vídeo para escolher o frame. O tempo crescia com a duração, e um vídeo válido de muitas horas poderia passar do limite de 60 min do ffmpeg e terminar em `error`.
  - Solução: a primeira tentativa usa a opção de entrada `-skip_frame nokey` (ffmpeg 5.1.9 no container), que decodifica só os quadros-chave. As tentativas do frame central não mudaram e cobrem a janela sem quadro-chave (coberto por teste, que falhou no código anterior).
  - Medição (2026-12-24): uma execução do ffmpeg no mesmo arquivo, com os argumentos do código novo: 168,1 s e pico de 248 MiB de memória residente, com JPEG de 1.416.022 bytes. O arquivo tem um quadro-chave a cada 2 s (conferido no primeiro minuto). Os 5 a 6 minutos anteriores vêm do teste manual, não de uma execução nas mesmas condições.
  - **Limitação:** o ganho no arquivo real (cerca de metade do tempo) foi bem menor que o do ensaio fora do projeto (MP4 H.264 de 1,5 GB: de 29 s para 2,5 s). O ffmpeg ainda lê a janela inteira do arquivo; a leitura é a causa provável do tempo restante (inferido, não medido em separado). Em codecs em que a opção não ajuda (VP9 no ensaio), o tempo continua crescendo com a duração.
  - Teste novo também para a capa embutida na thumbnail, que só era coberta na leitura de metadados (`probe`).
  - O `nestjs-worker` não foi reiniciado: ele roda com `ts-node` sem watch e só usa o código novo depois de reiniciar.
