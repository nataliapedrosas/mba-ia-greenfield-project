---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-20T21:10:15-04:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-20T21:10:10-04:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T21:09:47-04:00"
  docs/project-plan.md: "2026-12-17T08:36:51-04:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar no backend o upload de vídeos de até 10GB direto ao storage, com pré-cadastro como rascunho, processamento automático em segundo plano (metadados e thumbnail), URL única por vídeo, streaming e download.

Escopo: somente `nestjs-project/`. `next-frontend/` não é alterado nesta fase.

---

## Step Implementations

**Formato dos testes:** os E2E são descritos na tabela **Tests** de cada SI, como na Fase 02, sem specs separadas via `/plan-test-specs` _(confirmado pelo usuário na revisão do plano)_.

### SI-03.1 — Dependencies e Configuration Namespaces

**Description:** Instalar as dependências da fase e criar os namespaces `storage` e `queue` no padrão `registerAs` das fases anteriores.

**Technical actions:**

- Instalar no container, com versão exata: `@nestjs/bullmq@11.0.5`, `bullmq@6.9.0`, `ioredis@6.1.1`, `@aws-sdk/client-s3@3.1194.0`, `@aws-sdk/s3-request-presigner@3.1194.0` (per `phase-03-videos/TD-01`, `TD-02`; `library-refs.md`)
- Criar `src/config/storage.config.ts` — `registerAs('storage', ...)` com `STORAGE_ENDPOINT` (default `http://minio:9000`), `STORAGE_PUBLIC_ENDPOINT` (default `http://localhost:9000`, usado só para assinar URLs), `STORAGE_REGION` (default `us-east-1`), `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY` (obrigatórias), `STORAGE_BUCKET_ORIGINALS` (default `video-originals`), `STORAGE_BUCKET_THUMBNAILS` (default `video-thumbnails`) (per `phase-03-videos/TD-03`)
- Criar `src/config/queue.config.ts` — `registerAs('queue', ...)` com `REDIS_HOST` (default `redis`), `REDIS_PORT` (default `6379`), `QUEUE_PREFIX` (default `bull`)
- Atualizar `src/config/env.validation.ts`, `.env.example` e o `load` do `ConfigModule` em `app.module.ts`
- Criar `test/setup-env.ts` e incluí-lo em `setupFiles` (depois de `dotenv/config`) na config Jest do `package.json` e em `test/jest-e2e.json`: define `STORAGE_PUBLIC_ENDPOINT=http://minio:9000` e um `QUEUE_PREFIX` de teste, para que o worker do Compose, sempre ligado, não consuma jobs dos testes

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/config/env.validation.integration-spec.ts` | Integration | Credenciais de storage obrigatórias; defaults das demais variáveis |

**Dependencies:** None

**Acceptance criteria:**

- A aplicação falha no bootstrap, com erro do Joi, sem `STORAGE_ACCESS_KEY` ou `STORAGE_SECRET_KEY`
- Sem as demais variáveis novas, os defaults apontam para os serviços Compose `minio` e `redis`
- `npm ls` mostra as cinco bibliotecas nas versões listadas

---

### SI-03.2 — Infra: Redis, MinIO, Worker e FFmpeg no Docker

**Description:** Adicionar ao Compose a fila, o storage e o worker, que sobe junto com o ambiente, e instalar FFmpeg na imagem.

**Technical actions:**

- Serviço `redis` em `compose.yaml` — imagem `redis:8.2.7-alpine`, `--maxmemory-policy noeviction`, com healthcheck (per `phase-03-videos/TD-01`)
- Serviço `minio` — imagem `bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20`, porta 9000, volume nomeado para os dados, `MINIO_DEFAULT_BUCKETS=video-originals,video-thumbnails`, `MINIO_API_STALE_UPLOADS_EXPIRY=24h`, `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL=6h`, com healthcheck; não definir `MINIO_SKIP_CLIENT`; CORS padrão (per `phase-03-videos/TD-03`, `TD-08`)
- Serviço `nestjs-worker` — mesmo build e volume de `nestjs-api`, com `command: npm run start:worker:dev` (o processo sobe no `docker compose up -d`), `depends_on` com `condition: service_healthy` para `db`, `redis` e `minio`, e `restart: unless-stopped` (na primeira subida, as dependências npm podem ainda não estar instaladas no volume); `nestjs-api` continua ocioso e também passa a depender de `redis` e `minio` (per `phase-03-videos/TD-04`; confirmado pelo usuário na revisão do plano)
- Entrypoint mínimo do worker: `src/worker.ts` (`createApplicationContext`, `enableShutdownHooks`) e `src/worker.module.ts` (config e BullMQ com a fila `video-processing`), que registra em log a conexão com o Redis após `queue.waitUntilReady()`; scripts `start:worker` (`node dist/worker`) e `start:worker:dev` (`ts-node`, sem escrever em `dist/`, que a API em watch apaga)
- `Dockerfile.dev` — instalar `ffmpeg` (inclui `ffprobe`) pelo `apt` da imagem base, antes de `USER node`, e imprimir `ffmpeg -version` no build

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/worker.module.integration-spec.ts` | Integration | Módulo do worker compila |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Após `docker compose up -d` (com as dependências npm instaladas), o processo do worker está rodando em `nestjs-worker`, sem comando manual
- `docker compose logs nestjs-worker` mostra a conexão com o Redis
- `nestjs-worker` só inicia depois de `db`, `redis` e `minio` estarem saudáveis
- Os buckets `video-originals` e `video-thumbnails` existem após a primeira subida
- `redis-cli config get maxmemory-policy` retorna `noeviction`
- `ffmpeg -version` e `ffprobe -version` funcionam em `nestjs-api` e `nestjs-worker`
- O log de build registra a versão do FFmpeg instalada

---

### SI-03.3 — Video Entity e Migration

**Description:** Criar a entidade `Video` e sua migration, e ajustar os utilitários de teste afetados pela nova tabela.

**Technical actions:**

- Criar `src/videos/entities/video.entity.ts` conforme `### Data Model`, com `@ManyToOne(() => Channel)` e transformer para as colunas `bigint`
- Gerar `src/database/migrations/*-CreateVideos.ts` via `npm run migration:generate` e revisar o SQL (enum, unique, índices, FK)
- Atualizar `cleanAllTables` em `src/test/create-test-data-source.ts` para apagar `videos` antes de `channels`
- Atualizar `src/database/migrations.integration-spec.ts`: hoje ele espera duas migrations e reverte a de tokens; passa a esperar três, incluir `videos` e o enum de status na limpeza e verificar que `undoLastMigration` remove `videos`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | `public_id` único, `title` até 100, default `draft`, enum de status, FK do canal, colunas nulas, `bigint` lido como número |
| `src/database/migrations.integration-spec.ts` | Integration | Três migrations aplicam e a última reverte |

**Dependencies:** None

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` com constraints e índices do Data Model
- Inserir dois vídeos com o mesmo `public_id` falha com violação de unicidade
- Inserir vídeo com `channel_id` inexistente falha
- A suíte de integração existente continua passando com a nova FK

---

### SI-03.4 — Storage Module

**Description:** Encapsular o S3/MinIO em um `StorageService`, com um cliente interno para operações e um público só para assinar.

**Technical actions:**

- Criar `src/storage/storage.module.ts` — dois `S3Client` (`STORAGE_ENDPOINT` e `STORAGE_PUBLIC_ENDPOINT`), `forcePathStyle: true`, `requestChecksumCalculation` e `responseChecksumValidation` em `WHEN_REQUIRED` (per `phase-03-videos/TD-03`; `library-refs.md`)
- Criar `src/storage/storage.service.ts` — multipart: `createMultipartUpload` (com `ContentType`), `listParts`, `completeMultipartUpload`, `abortMultipartUpload` (per `TD-02`)
- No mesmo serviço — objetos: `headObject` (retorna `null` se ausente), `deleteObject`, `downloadToFile` (stream para disco, sem bufferizar), `uploadFile` (per `TD-04`)
- No mesmo serviço — assinatura com `getSignedUrl` de `@aws-sdk/s3-request-presigner` e o cliente público: `UploadPartCommand` e `GetObjectCommand` (com `ResponseContentDisposition` opcional), retornando `{ url, expiresAt }` (per `TD-02`, `TD-06`)
- Traduzir os erros do S3 em erros próprios do módulo (multipart inexistente, lista de partes recusada: `InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`), confirmando os nomes contra o MinIO

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/storage/storage.service.integration-spec.ts` | Integration | No MinIO: multipart com upload pela URL assinada e `ETag`; `listParts`; erros de `NoSuchUpload` e lista recusada; `headObject`/`deleteObject` idempotente; GET assinado com Range retorna 206 e com `Content-Disposition` |
| `src/storage/storage.module.spec.ts` | Unit | Módulo compila com a config de storage |

**Dependencies:** SI-03.1, SI-03.2

**Acceptance criteria:**

- Um `PUT` em uma URL de parte assinada grava a parte e devolve `ETag`
- As URLs assinadas usam o host de `STORAGE_PUBLIC_ENDPOINT`; as operações da API usam `STORAGE_ENDPOINT`
- Um `GET` assinado com header `Range` responde 206 com `Content-Range`
- Completar um multipart já concluído ou abortado é reportado como multipart inexistente

---

### SI-03.5 — Queue e Producer

**Description:** Configurar o BullMQ e o produtor da fila `video-processing`.

**Technical actions:**

- Registrar `BullModule.forRootAsync` (host, porta e `prefix` de `queue.config.ts`) e `BullModule.registerQueue({ name: 'video-processing' })` (per `phase-03-videos/TD-01`; `library-refs.md`)
- Criar `src/videos/video-queue.constants.ts` — nomes da fila e do job, opções de `attempts`, `backoff`, `jitter` e `removeOnComplete` de `### Events/Messages`
- Criar `src/videos/video-queue.service.ts` — `enqueue(videoId)` com `jobId = videoId` (per `TD-02`)
- No mesmo serviço — `requeue(videoId)`: `getJob` + `remove` + `add` com o mesmo `jobId`; falha no `remove()` vira erro de job travado (per `TD-07`)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/video-queue.service.integration-spec.ts` | Integration | No Redis: `enqueue` repetido não duplica; `requeue` de job falho zera as tentativas; job travado gera o erro |

**Dependencies:** SI-03.1, SI-03.2

**Acceptance criteria:**

- Dois `enqueue` do mesmo vídeo deixam um único job na fila
- `requeue` sobre um job falho cria um job novo com `attemptsMade` igual a 0
- `requeue` sobre um job travado falha sem criar outro job

---

### SI-03.6 — Início do Upload e Pré-cadastro do Rascunho

**Description:** Implementar `POST /videos`, que cria o rascunho no canal do usuário e inicia o multipart.

**Route:** POST /videos

**Technical actions:**

- Criar `src/videos/videos.module.ts`, `videos.service.ts` e `videos.controller.ts` (com `@Throttle` de classe conforme `### API Contracts`) e registrar o módulo em `AppModule`; adicionar `findByUserId` em `ChannelsService` (a consulta de canal fica no módulo de canais)
- Criar `src/videos/dto/create-video.dto.ts` conforme `#### Validation Rules` (per `TD-02`)
- Criar `src/videos/public-id.util.ts` — 11 caracteres base64url com `node:crypto`; no insert, nova tentativa em violação de unicidade de `public_id`, com limite de tentativas (per `TD-05`)
- Em `VideosService.startUpload`: gerar o UUID, `createMultipartUpload` em `videos/{videoId}/source`, inserir o draft com `upload_id`; se o insert falhar, abortar o multipart (compensação, padrão herdado da Fase 02)
- Adicionar em `domain.exception.ts` as sete exceções de `### Error Catalog`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/public-id.util.spec.ts` | Unit | 11 caracteres, alfabeto base64url |
| `src/videos/videos.service.spec.ts` | Unit | `partCount`, nova tentativa em colisão, abort quando o insert falha |
| `src/videos/videos.service.integration-spec.ts` | Integration | Draft persistido no canal do usuário com `upload_id`; multipart existe no MinIO |
| `src/videos/videos.module.integration-spec.ts` | Integration | Módulo compila com TypeORM, storage e fila |
| `test/videos-upload.e2e-spec.ts` | E2E | 201; 400 para MIME, tamanho, título vazio e campo desconhecido; 401 sem token; limite acima de 10 req/60s |

**Dependencies:** SI-03.3, SI-03.4, SI-03.5

**Acceptance criteria:**

- `POST /videos` válido retorna 201 com `{ id, title, status: "draft", partSize: 104857600, partCount }`
- A resposta não contém o UUID interno nem o `UploadId`
- `sizeBytes` 10000000000 é aceito com `partCount` 96; 10000000001 retorna 400 e nada é criado
- `title` é salvo sem espaços nas pontas; só espaços ou mais de 100 caracteres retorna 400
- `mimeType` diferente de `video/mp4` e `video/webm` retorna 400
- Sem token retorna 401
- A 11ª requisição em 60s ainda é atendida (o limite da rota é 100)

---

### SI-03.7 — Retomada do Upload

**Description:** Emitir URLs de partes e listar as partes já enviadas.

**Route:** POST /videos/{id}/upload/part-urls, GET /videos/{id}/upload/parts

**Technical actions:**

- Em `VideosService`, criar a busca por `public_id` restrita ao dono (404 `VIDEO_NOT_FOUND`), reutilizada pelas rotas de upload e `reprocess`
- `createPartUrls`: status (409), `listParts` para detectar expiração (410), assinar cada parte com 1h (per `TD-02`)
- `listUploadedParts`: mesmas checagens, resposta em ordem crescente de `partNumber`
- Criar `src/videos/dto/part-urls.dto.ts` e as duas rotas no controller

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Ordem dono → status → `listParts`; sem `listParts` fora de `draft` |
| `test/videos-upload.e2e-spec.ts` | E2E | 200 nas duas rotas com upload real; 400; 404 para outro usuário; 409; 410 após abort |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- `part-urls` retorna 200 com uma URL utilizável por parte pedida e `expiresAt` cerca de 1h à frente
- Depois de enviar uma parte, `GET .../upload/parts` a lista com `etag` e `size`
- `partNumbers` vazio, repetido, 0 ou 97 retorna 400
- Outro usuário recebe 404 `VIDEO_NOT_FOUND` nas duas rotas
- Vídeo fora de `draft` retorna 409 `INVALID_VIDEO_STATUS`
- Multipart inexistente em `draft` retorna 410 `UPLOAD_EXPIRED` e o vídeo continua `draft`

---

### SI-03.8 — Conclusão do Upload

**Description:** Concluir o multipart, conferir o tamanho e enfileirar o processamento, de forma idempotente.

**Route:** POST /videos/{id}/upload/complete

**Technical actions:**

- Criar `src/videos/dto/complete-upload.dto.ts` (validação aninhada) e a rota com resposta 202
- Implementar `completeUpload` na ordem de `### API Contracts`. **ADV-5:** a detecção de multipart inexistente é feita pelo próprio `CompleteMultipartUpload` (sem `ListParts` prévio); em `NoSuchUpload`, seguir com `HeadObject`. A lista `parts` é repassada como recebida
- Executar a conclusão em uma transação com lock pessimista na linha do vídeo: o `enqueue` acontece antes do commit; se falhar, há rollback e o vídeo continua `draft`; repetir a chamada recupera (objeto presente). Isso também serializa conclusões simultâneas
- Na divergência de tamanho: `deleteObject`, gravar `error` + `UPLOAD_SIZE_MISMATCH`, fazer commit e só então lançar o 422 (per `TD-02`)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Cada ramo da ordem das checagens; falha no `enqueue` mantém `draft` |
| `src/videos/videos.service.integration-spec.ts` | Integration | Draft com multipart já concluído no S3 segue para `processing` (ADV-5); repetição não cria outro job |
| `test/videos-upload.e2e-spec.ts` | E2E | 202; 400; 404; 410; 422 `INVALID_UPLOAD_PARTS`; 422 `UPLOAD_SIZE_MISMATCH`; repetição em `processing` e em `error` (ADV-2) |

**Dependencies:** SI-03.6, SI-03.5

**Acceptance criteria:**

- Conclusão válida retorna 202 com `status: "processing"` e há um job com `jobId` igual ao UUID do vídeo
- Repetir a conclusão retorna 202 com o estado atual, sem novo job
- **ADV-2:** repetir a conclusão de um vídeo em `error` (após o 422 `UPLOAD_SIZE_MISMATCH`) retorna 202 com `status: "error"`, não 422, e nada é enfileirado
- `etag` incorreto retorna 422 `INVALID_UPLOAD_PARTS`; o vídeo continua `draft` e uma nova chamada correta funciona
- Tamanho real diferente do declarado retorna 422 `UPLOAD_SIZE_MISMATCH`, apaga o objeto e deixa o vídeo em `error`
- Multipart e objeto ausentes retornam 410 `UPLOAD_EXPIRED`
- `parts` vazio, com mais de 96 itens ou `partNumber` repetido retorna 400

---

### SI-03.9 — Cancelamento do Upload

**Description:** Permitir ao dono descartar um rascunho e limpar o storage.

**Route:** DELETE /videos/{id}/upload

**Technical actions:**

- Implementar `cancelUpload`: dono (404), status (409), `abortMultipartUpload` tratando `NoSuchUpload` como sucesso, `deleteObject` do original, remover o registro (per `phase-03-videos/TD-08`)
- Usar o mesmo lock da linha de SI-03.8, para o cancelamento não correr em paralelo com a conclusão
- Adicionar a rota com resposta 204

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | `NoSuchUpload` como sucesso; ordem das checagens |
| `test/videos-upload.e2e-spec.ts` | E2E | 204 com multipart ativo, expirado e com objeto já presente; 404; 409 |

**Dependencies:** SI-03.6, SI-03.8

**Acceptance criteria:**

- `DELETE` de um draft retorna 204; o registro, o multipart e o objeto deixam de existir
- Multipart já expirado também retorna 204
- Outro usuário recebe 404; vídeo fora de `draft` retorna 409 `INVALID_VIDEO_STATUS`

---

### SI-03.10 — Media Processing Service

**Description:** Extrair metadados com `ffprobe` e gerar a thumbnail com `ffmpeg`, a partir de um arquivo local.

**Technical actions:**

- Criar `src/video-processing/media.service.ts` — executar os binários com `child_process.spawn` e argumentos em array, sem shell (per `phase-03-videos/TD-04`)
- `probe(path)`: saída JSON do `ffprobe` → duração, largura, altura, codec de vídeo, codec de áudio (ou `null`), container
- `assertSupportedFormat`: MP4 (H.264; áudio AAC) ou WebM (VP8/VP9/AV1; áudio Opus/Vorbis); sem áudio é aceito (per `TD-07`)
- `generateThumbnail`: JPEG de frame representativo (filtro `thumbnail`) amostrado entre 10% e 90% da duração; se a janela não produzir frame, usar o frame central
  - Revisão de 2026-12-24: na janela, só os quadros-chave são decodificados (`-skip_frame nokey`); o frame central segue sem a opção (per `TD-04`)
- Classificar erros: saída não zero ao ler o arquivo → `INVALID_MEDIA`; formato fora da lista → `UNSUPPORTED_MEDIA_FORMAT`; falha ao iniciar o processo, sinal ou erro de disco → transitório

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-processing/media.service.spec.ts` | Unit | Lista de formatos aceitos e classificação de erros |
| `src/video-processing/media.service.integration-spec.ts` | Integration | Com fixtures geradas pelo próprio `ffmpeg` no teste: metadados de MP4 e WebM, vídeo sem áudio, vídeo muito curto, arquivo corrompido, codec não aceito |

**Dependencies:** SI-03.2

**Acceptance criteria:**

- MP4 e WebM válidos retornam os metadados listados
- Vídeo sem áudio retorna `audioCodec` `null`
- Um vídeo muito curto ainda produz um JPEG
- Arquivo que não é vídeo é classificado como `INVALID_MEDIA`
- Codec fora da lista é classificado como `UNSUPPORTED_MEDIA_FORMAT`

**Limitação conhecida:** um arquivo MKV com codecs aceitos para WebM (VP8/VP9/AV1; Opus/Vorbis ou sem áudio) é aceito como WebM, porque o `ffprobe` reporta `matroska,webm` para os dois. O comportamento é mantido _(confirmado pelo usuário na revisão do plano)_.

---

### SI-03.11 — Video Worker

**Description:** Criar o processo worker que consome a fila e leva o vídeo a `ready` ou `error`.

**Technical actions:**

- Completar o `src/worker.module.ts` criado em SI-03.2 com TypeORM (`Video`, `Channel` e `User`), storage e media, mantendo o log de conexão com o Redis; o serviço `nestjs-worker` passa a consumir a fila
- Criar `src/video-processing/video.processor.ts` (`@Processor`, `WorkerHost`), registrado só no `WorkerModule`: ler o vídeo com o lock da linha e ignorar se não existir ou não estiver em `processing` (per `TD-04`)
- Baixar o original para um diretório temporário, processar, enviar a thumbnail, gravar metadados e `ready` (anulando `failure_code` e `failure_message`) com update condicional a `processing`; remover os temporários em `finally`
- Falha permanente: gravar `error`, `failure_code` e mensagem sanitizada, e lançar `UnrecoverableError`; detalhe técnico só no log
- `@OnWorkerEvent('failed')`: se o job terminou em `failed` e o vídeo segue em `processing` (inclui job estagnado), gravar `error` + `PROCESSING_RETRIES_EXHAUSTED` (per `TD-07`)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-processing/video.processor.spec.ts` | Unit | Idempotência, falha permanente sem retry, retry transitório, limpeza em `finally` |
| `src/video-processing/video.processor.integration-spec.ts` | Integration | Fila, MinIO e banco reais: `processing` → `ready` com thumbnail; arquivo inválido → `error` |
| `src/worker.module.integration-spec.ts` | Integration | Módulo completo compila |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4, SI-03.5, SI-03.10

**Acceptance criteria:**

- Um job de vídeo válido termina com `ready`, metadados, `size_bytes` e thumbnail em `video-thumbnails`
- Mídia inválida ou não suportada vai a `error` com o `failure_code` correspondente após uma única tentativa
- Falha transitória é tentada até 3 vezes e então grava `PROCESSING_RETRIES_EXHAUSTED`
- Nenhum arquivo temporário permanece após sucesso ou falha
- A API não consome jobs da fila
- Com o `nestjs-worker` do Compose ativo, um upload concluído pela API chega a `ready` sem comando manual
- O worker do Compose não consome jobs dos testes, que usam o `QUEUE_PREFIX` de teste (SI-03.1)

---

### SI-03.12 — Reprocessamento

**Description:** Permitir ao dono reenfileirar um vídeo com falha transitória.

**Route:** POST /videos/{id}/reprocess

**Technical actions:**

- Implementar `reprocess` na ordem de `### API Contracts`; a recusa por falha permanente usa só o `failure_code` persistido (per `phase-03-videos/TD-07`)
- Na mesma transação com lock: mudar `error` → `processing` e chamar `requeue`; se o job estiver travado, rollback (o vídeo permanece em `error`) e 409 `VIDEO_JOB_LOCKED`
- Adicionar a rota com resposta 202

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Ordem das checagens; permanente não faz I/O; rollback com job travado |
| `test/videos-upload.e2e-spec.ts` | E2E | 202; 404; 409 `INVALID_VIDEO_STATUS`; 422 nos dois casos; 409 `VIDEO_JOB_LOCKED` |

**Dependencies:** SI-03.5, SI-03.7

**Acceptance criteria:**

- Vídeo em `error` com `PROCESSING_RETRIES_EXHAUSTED` e objeto presente retorna 202 com `status: "processing"` e um job novo
- `UPLOAD_SIZE_MISMATCH`, `UNSUPPORTED_MEDIA_FORMAT` e `INVALID_MEDIA` retornam 422 `VIDEO_NOT_REPROCESSABLE`
- Objeto ausente retorna 422 `VIDEO_NOT_REPROCESSABLE`
- Vídeo fora de `error` retorna 409 `INVALID_VIDEO_STATUS`
- Job travado retorna 409 `VIDEO_JOB_LOCKED` e o vídeo continua em `error`

---

### SI-03.13 — Autenticação Opcional

**Description:** Criar o decorator para rotas públicas que distinguem o dono.

**Technical actions:**

- Criar `src/auth/decorators/optional-auth.decorator.ts` — `@OptionalAuth()` (per `phase-03-videos/TD-06`)
- Atualizar `JwtAuthGuard`: com o decorator e sem header `Authorization`, seguir anônimo; com header, validar como hoje (inválido, expirado ou mal formado → 401); `@Public()` não muda

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/auth/guards/jwt-auth.guard.spec.ts` | Unit | Sem header, token válido, token inválido ou expirado, header mal formado; `@Public()` inalterado |

**Dependencies:** None

**Acceptance criteria:**

- Rota com `@OptionalAuth()` sem token é atendida sem `request.user`
- Com token válido, `request.user` é preenchido
- Com token inválido ou expirado, retorna 401
- Os testes de autenticação da Fase 02 continuam passando

---

### SI-03.14 — Recurso do Vídeo

**Description:** Implementar `GET /videos/{id}`, a URL única de cada vídeo, com a política de acesso por dono e status.

**Route:** GET /videos/{id}

**Technical actions:**

- Implementar em `VideosService` a política de `### Authorization Matrix` (dono pelo canal; demais só `ready`; 404 caso contrário)
- Criar `src/videos/dto/video-response.dto.ts` — mapeamento de `### API Contracts`, com `failureCode` omitido fora do caso permitido e thumbnail assinada por 1h
- Adicionar a rota com `@OptionalAuth()`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Matriz dono/não dono por status; campos condicionais |
| `test/videos-playback.e2e-spec.ts` | E2E | 200 por perfil e status; 404 para não `ready`; 401 com token inválido; campos `null` e `failureCode` |

**Dependencies:** SI-03.4, SI-03.6, SI-03.13

**Acceptance criteria:**

- O dono recebe 200 em qualquer status
- Anônimo e outro usuário recebem 200 só em `ready`; nos demais, 404 igual ao de um ID inexistente
- `failureCode` aparece somente para o dono em `error`
- Fora de `ready`, metadados e thumbnail são `null`
- Em `ready`, `thumbnailUrl` baixa um JPEG e `thumbnailUrlExpiresAt` fica cerca de 1h à frente

---

### SI-03.15 — Streaming e Download

**Description:** Emitir URLs pré-assinadas do original para reprodução por Range e para download.

**Route:** GET /videos/{id}/stream, GET /videos/{id}/download

**Technical actions:**

- Implementar as duas operações: só `ready` (404 também para o dono); `stream` com 6h e `download` com 1h (per `phase-03-videos/TD-06`)
- Criar `src/videos/content-disposition.util.ts` — nome do arquivo a partir de `title` e `container`, com `filename` ASCII e `filename*` UTF-8, conforme a Revision de nome do arquivo de `TD-06`
- Gerar as URLs com `StorageService`, que usa `getSignedUrl` de `@aws-sdk/s3-request-presigner` 3.1194.0 (**ADV-4:** biblioteca fixada em `TD-02` e `library-refs.md`; a linha **Libraries** de `TD-06` não a cita)
- Adicionar as rotas com `@OptionalAuth()`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/content-disposition.util.spec.ts` | Unit | Caracteres inválidos, acentos, título que fica vazio (`video`), `' ( ) *`, extensão `.mp4`/`.webm` |
| `test/videos-playback.e2e-spec.ts` | E2E | 200 e expirações; 206 com Range na URL; `Content-Disposition` no download; 404; 401 |

**Dependencies:** SI-03.14

**Acceptance criteria:**

- `stream` retorna 200 com `{ url, expiresAt }`, expiração em 6h; um `GET` com `Range` na URL retorna 206 sem passar pela API
- `download` retorna URL de 1h cuja resposta traz `Content-Disposition: attachment` com o nome derivado do título
- Vídeo fora de `ready` retorna 404, inclusive para o dono
- Token inválido retorna 401

---

### SI-03.16 — OpenAPI, Fluxo Completo e Documentação

**Description:** Documentar as novas rotas, provar o fluxo de ponta a ponta e registrar a operação local e de produção.

**Technical actions:**

- Adicionar os decorators explícitos do Swagger (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, erros por status) nas rotas de vídeo (per `openapi-docs-nestjs/TD-01`)
- Regenerar `openapi.json` com `npm run openapi:export` (per `openapi-docs-nestjs/TD-02`)
- Criar o teste de fluxo completo, com o `WorkerModule` iniciado no próprio teste
- Atualizar `README.md`: serviços novos; o worker sobe com o `docker compose up -d`, como acompanhar com `docker compose logs nestjs-worker` e reiniciá-lo após mudar o código (`docker compose restart nestjs-worker`, pois não há watch); reserva de disco temporário (até 10GB por job) e requisitos do S3 de produção — lifecycle `AbortIncompleteMultipartUpload` e `BucketCORS` com origins explícitas, expondo `ETag`, `Accept-Ranges`, `Content-Range` e `Content-Length`; RustFS `1.1.0` como alternativa local (per `TD-03`, `TD-08`). Lifecycle e CORS de produção ficam só documentados _(confirmado pelo usuário na revisão do plano)_

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `test/videos-flow.e2e-spec.ts` | E2E | Iniciar → enviar → concluir → processar → consultar → stream → download |
| `test/swagger.e2e-spec.ts` | E2E | Rotas de vídeo presentes no documento |

**Dependencies:** SI-03.9, SI-03.11, SI-03.12, SI-03.15

**Acceptance criteria:**

- Um vídeo real enviado pelas URLs assinadas chega a `ready` e pode ser reproduzido e baixado
- `openapi.json` lista as nove rotas com suas respostas de erro
- O `README.md` permite subir o ambiente, com o worker já em execução, e iniciar a API

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK | Chave interna, gerada pela aplicação antes do insert (compõe as chaves de storage) |
| public_id | varchar(11) | unique, not null | ID curto base64url; é o `{id}` das rotas (TD-05) |
| channel_id | uuid | FK → channels.id, not null | O dono do vídeo é o dono do canal |
| title | varchar(100) | not null | |
| status | enum | not null, default `draft`; `draft`, `processing`, `ready`, `error` | |
| failure_code | varchar | nullable | Catálogo em Error Catalog; anulado em `ready` |
| failure_message | text | nullable | Mensagem sanitizada (TD-07); interna, nunca exposta |
| upload_id | varchar | not null | `UploadId` do multipart S3; nunca exposto |
| declared_size_bytes | bigint | not null | `sizeBytes` informado no início |
| size_bytes | bigint | nullable | Tamanho real; preenchido em `ready` |
| duration | double precision | nullable | Segundos |
| width | integer | nullable | |
| height | integer | nullable | |
| video_codec | varchar | nullable | |
| audio_codec | varchar | nullable | `null` também em vídeo sem áudio |
| container | varchar | nullable | Valor do `ffprobe` |
| created_at | timestamp | not null, auto-generated | |
| updated_at | timestamp | not null, auto-generated | |

**Relations:** Video → Channel (many-to-one, via `channel_id`)
**Indexes:** `(public_id)` unique; `(channel_id)`
**Colunas `bigint`:** usar um transformer do TypeORM para expor `number` (10.000.000.000 cabe no inteiro seguro do JavaScript).

#### Objetos no storage

| Bucket | Key | Escrito por |
|--------|-----|-------------|
| video-originals | `videos/{videoId}/source` | Cliente (multipart com URLs pré-assinadas) |
| video-thumbnails | `videos/{videoId}/thumbnail.jpg` | Worker |

`{videoId}` é o UUID interno. Os dois buckets são privados.

---

### API Contracts

Em todas as rotas `{id}` é o `public_id`. O controller tem `@Throttle({ default: { limit: 100, ttl: 60000 } })` na classe; o `@nestjs/throttler` conta o limite por rota e por IP. Toda rota pode responder 429. Rotas que exigem token respondem 401 sem token válido.

**Revisão posterior aos SIs (503 com o storage indisponível):** o cliente S3 não tinha timeout. Com um storage que aceita a conexão e não responde, a requisição ficava pendente, em `upload/complete`, `DELETE` e `reprocess` com o lock da linha e uma conexão do banco, e o download do worker parava a fila. As rotas que chamam o storage (`POST /videos`, `part-urls`, `parts`, `upload/complete`, `DELETE` e `reprocess`) passam a responder 503 STORAGE_UNAVAILABLE em caso de timeout, prazo esgotado, falha de conexão ou 5xx do storage; os demais erros não mudam, e o erro original vai para o log. Limites:
- Conexão: 3s. Inatividade do socket: 30s. Até 3 tentativas do SDK.
- Prazo total por chamada, incluindo as tentativas: 10s (criação, listagem, `HeadObject`, exclusão e abort) e 60s (envio da thumbnail).
- `CompleteMultipartUpload`: prazo de 120s, inatividade de 120s e **uma só tentativa**, em um cliente S3 próprio, porque o storage pode levar minutos para montar um objeto grande e uma repetição concorreria com a conclusão em andamento.
- Download do original no worker: sem prazo total, só inatividade, para não interromper um download lento que avança.

No worker, a falha é transitória (retry e, esgotadas as tentativas, `PROCESSING_RETRIES_EXHAUSTED`). As URLs pré-assinadas são geradas localmente, então os `GET` de vídeo, `stream` e `download` não mudam.

#### POST /videos (SI-03.6)

**Request body:**
- title: string, required — `trim`, não vazio, máximo 100 caracteres
- mimeType: string, required — `video/mp4` ou `video/webm`
- sizeBytes: integer, required — de 1 a 10000000000

**Response 201:** `{ id, title, status, partSize, partCount }` — `status` é `draft`, `partSize` é 104857600, `partCount` é `ceil(sizeBytes / partSize)`

**Error responses:**
- 400 VALIDATION_ERROR: corpo inválido ou com campo desconhecido
- 401: sem token válido
- 503 STORAGE_UNAVAILABLE: o storage não respondeu na abertura do multipart (nenhum vídeo é criado)

---

#### POST /videos/{id}/upload/part-urls (SI-03.7)

**Request body:** `{ partNumbers: number[] }` — 1 a 96 itens, inteiros de 1 a 96, sem repetição

**Response 200:** `{ parts: [{ partNumber, url, expiresAt }] }` — URL válida por 1h, `expiresAt` em ISO 8601

**Error responses (na ordem das checagens):**
- 400 VALIDATION_ERROR
- 404 VIDEO_NOT_FOUND: inexistente ou de outro dono
- 409 INVALID_VIDEO_STATUS: status diferente de `draft`
- 410 UPLOAD_EXPIRED: `ListParts` não encontra o multipart
- 503 STORAGE_UNAVAILABLE: o `ListParts` não respondeu (o vídeo não muda)

---

#### GET /videos/{id}/upload/parts (SI-03.7)

**Response 200:** `{ parts: [{ partNumber, etag, size }] }` — ordem crescente de `partNumber`, sem paginação

**Error responses:** 404, 409, 410 e 503 STORAGE_UNAVAILABLE, como em `part-urls`

---

#### POST /videos/{id}/upload/complete (SI-03.8)

**Request body:** `{ parts: [{ partNumber, etag }] }` — 1 a 96 itens; `partNumber` inteiro de 1 a 96 sem repetição; `etag` string não vazia

**Response 202:** `{ id, title, status }` — `processing`; na repetição, o status atual

**Ordem das checagens** (o DTO é validado antes de todas):
1. Dono — 404 VIDEO_NOT_FOUND
2. Status diferente de `draft` — 202 com o estado existente
3. Multipart inexistente (`NoSuchUpload`) — `HeadObject`: objeto presente segue para 5; ausente responde 410 UPLOAD_EXPIRED
4. Multipart existente — `CompleteMultipartUpload`; lista recusada responde 422 INVALID_UPLOAD_PARTS (vídeo continua `draft`, multipart não é abortado)
5. `HeadObject` — tamanho diferente do declarado ou acima de 10000000000 responde 422 UPLOAD_SIZE_MISMATCH (apaga o objeto, vídeo vai a `error`, nada é enfileirado)
6. Enfileiramento — 202; fila indisponível responde 503 VIDEO_QUEUE_UNAVAILABLE (rollback, vídeo continua `draft`)

Nos passos 3 a 5, storage indisponível responde 503 STORAGE_UNAVAILABLE (rollback, vídeo continua `draft`, linha liberada). Se o storage concluir o multipart sem que a resposta chegue, repetir a chamada recupera pelo `HeadObject` (passo 3).

**Revisão após o SI-03.12 (503 na conclusão):** com o Redis indisponível, o `add` do BullMQ esperava a reconexão sem limite e a requisição mantinha o lock da linha e uma conexão do banco. O produtor passou a usar `enableOfflineQueue: false` e um prazo de 5s para os comandos de fila de cada requisição; a conexão do Worker não mudou. Como o multipart já foi concluído no storage, até a nova conclusão dar certo `part-urls` e `parts` respondem 410 UPLOAD_EXPIRED; repetir a conclusão recupera pelo `HeadObject` (passo 3).

---

#### DELETE /videos/{id}/upload (SI-03.9)

**Response 204:** sem corpo

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 INVALID_VIDEO_STATUS: status diferente de `draft`
- 503 STORAGE_UNAVAILABLE: o abort ou a exclusão do objeto não responderam (o vídeo continua `draft`; repetir conclui a limpeza)

---

#### POST /videos/{id}/reprocess (SI-03.12)

**Response 202:** `{ id, title, status }` — `processing`

**Error responses (na ordem das checagens):**
- 404 VIDEO_NOT_FOUND
- 409 INVALID_VIDEO_STATUS: status diferente de `error`
- 422 VIDEO_NOT_REPROCESSABLE: `failure_code` permanente
- 422 VIDEO_NOT_REPROCESSABLE: objeto ausente no storage
- 409 VIDEO_JOB_LOCKED: job anterior ainda travado pelo worker (o vídeo permanece em `error`)
- 503 STORAGE_UNAVAILABLE: o `HeadObject` não respondeu (o vídeo permanece em `error`; vem antes das checagens do objeto e do job)
- 503 VIDEO_QUEUE_UNAVAILABLE: falha de conexão com o Redis ou prazo esgotado (o vídeo permanece em `error`, com o mesmo `failure_code`)

**Revisão após o SI-03.12 (503 no reprocessamento):** mesmo motivo da conclusão do upload. `getJob`, `remove` e `add` dividem um único prazo de 5s. Falha de conexão no `remove()` passa a responder 503; o 409 VIDEO_JOB_LOCKED continua para as demais falhas do `remove()`.

---

#### GET /videos/{id} (SI-03.14)

**Autenticação:** opcional

**Response 200:** `{ id, title, status, failureCode, duration, width, height, videoCodec, audioCodec, container, sizeBytes, createdAt, updatedAt, thumbnailUrl, thumbnailUrlExpiresAt }`
- `failureCode`: presente somente para o dono e com status `error`
- `duration`, `width`, `height`, `videoCodec`, `audioCodec`, `container`, `sizeBytes`: `null` fora de `ready`
- `thumbnailUrl`, `thumbnailUrlExpiresAt`: `null` fora de `ready`; válidos por 1h

**Error responses:**
- 401: token presente e inválido ou expirado
- 404 VIDEO_NOT_FOUND: inexistente, ou não `ready` para quem não é o dono

---

#### GET /videos/{id}/stream e GET /videos/{id}/download (SI-03.15)

**Autenticação:** opcional

**Response 200:** `{ url, expiresAt }` — sem redirect; `stream` expira em 6h, `download` em 1h

**Error responses:**
- 401: token presente e inválido ou expirado
- 404 VIDEO_NOT_FOUND: inexistente ou status diferente de `ready` (também para o dono)

#### Validation Rules — Video DTOs

| Field | Rule |
|-------|------|
| title | string; `trim` antes de validar; não vazio; máximo 100 caracteres; sem byte nulo _(revisão posterior aos SIs, ver nota abaixo)_ |
| mimeType | `video/mp4` ou `video/webm` |
| sizeBytes | inteiro; mínimo 1; máximo 10000000000 |
| partNumbers | array de 1 a 96 inteiros de 1 a 96, sem repetição |
| parts | array de 1 a 96 objetos; `partNumber` de 1 a 96 sem repetição; `etag` não vazio e sem byte nulo _(revisão posterior aos SIs, ver nota abaixo)_ |

**Revisão posterior aos SIs (byte nulo no corpo):** um byte nulo (U+0000) em `title` ou em `parts[].etag` respondia 500: o PostgreSQL não o aceita em texto e o storage recusa o XML que o contém. O DTO passa a rejeitá-lo com 400 VALIDATION_ERROR, antes de tocar no banco ou no storage, sem removê-lo do valor. Os demais caracteres do `title` continuam aceitos.

---

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (não dono) | Owner |
|----------|-----------|--------------------------|-------|
| POST /videos | 401 | ✓ (cria no próprio canal) | ✓ |
| POST /videos/{id}/upload/part-urls | 401 | 404 | ✓ em `draft` |
| GET /videos/{id}/upload/parts | 401 | 404 | ✓ em `draft` |
| POST /videos/{id}/upload/complete | 401 | 404 | ✓ |
| DELETE /videos/{id}/upload | 401 | 404 | ✓ em `draft` |
| POST /videos/{id}/reprocess | 401 | 404 | ✓ em `error` |
| GET /videos/{id} | ✓ somente `ready` | ✓ somente `ready` | ✓ qualquer status |
| GET /videos/{id}/stream | ✓ somente `ready` | ✓ somente `ready` | ✓ somente `ready` |
| GET /videos/{id}/download | ✓ somente `ready` | ✓ somente `ready` | ✓ somente `ready` |

Nas três rotas `GET` com autenticação opcional, um token inválido ou expirado responde 401. Visibilidade público/unlisted é das Fases 04/05.

---

### Error Catalog

Formato herdado da Fase 02: `{ statusCode, error, message }`. Todas as exceções de domínio estendem `DomainException`. O código `VIDEO_NOT_FOUND` e as mensagens em inglês abaixo foram propostos no plano _(confirmado pelo usuário na revisão do plano)_.

| Code | HTTP | Exception | Message | Trigger |
|------|------|-----------|---------|---------|
| VIDEO_NOT_FOUND | 404 | VideoNotFoundException | Video not found | Vídeo inexistente, de outro dono ou indisponível para quem pede |
| INVALID_VIDEO_STATUS | 409 | InvalidVideoStatusException | Video status does not allow this operation | `part-urls`, `parts`, `DELETE` fora de `draft`; `reprocess` fora de `error` |
| UPLOAD_EXPIRED | 410 | UploadExpiredException | Upload has expired | Multipart inexistente em vídeo `draft` |
| UPLOAD_SIZE_MISMATCH | 422 | UploadSizeMismatchException | Uploaded file size does not match the declared size | Conclusão com tamanho real divergente |
| INVALID_UPLOAD_PARTS | 422 | InvalidUploadPartsException | Uploaded parts list was rejected | S3 recusa a lista no `CompleteMultipartUpload` |
| VIDEO_NOT_REPROCESSABLE | 422 | VideoNotReprocessableException | Video cannot be reprocessed | Falha permanente ou objeto ausente |
| VIDEO_JOB_LOCKED | 409 | VideoJobLockedException | Processing job is still locked, try again later | `job.remove()` falha no `reprocess`, exceto por conexão ou prazo |
| VIDEO_QUEUE_UNAVAILABLE | 503 | VideoQueueUnavailableException | Video processing is temporarily unavailable, try again later | Redis indisponível ou prazo de 5s esgotado em `upload/complete` e `reprocess` _(revisão após o SI-03.12, ver API Contracts)_ |
| STORAGE_UNAVAILABLE | 503 | StorageUnavailableException | Storage is temporarily unavailable, try again later | Timeout, prazo esgotado, falha de conexão ou 5xx do storage em `POST /videos`, `part-urls`, `parts`, `upload/complete`, `DELETE` e `reprocess` _(revisão posterior aos SIs, ver API Contracts)_ |

**Catálogo de `failure_code`** (valor persistido no vídeo, não é resposta de erro por si só):

| failure_code | Tipo | Gravado por | Quando |
|--------------|------|-------------|--------|
| UPLOAD_SIZE_MISMATCH | permanente | API | Divergência de tamanho na conclusão |
| UNSUPPORTED_MEDIA_FORMAT | permanente | Worker | Container ou codec fora da lista aceita |
| INVALID_MEDIA | permanente | Worker | `ffprobe` ou thumbnail não conseguem ler o arquivo |
| PROCESSING_RETRIES_EXHAUSTED | transitório | Worker | Tentativas esgotadas |

---

### Events/Messages

#### Fila `video-processing` — job `process-video`

**Payload:**

```json
{ "videoId": "uuid interno" }
```

**jobId:** `videoId` (TD-02)
**Producer:** `VideoQueueService`, na conclusão do upload e no `reprocess` (per `phase-03-videos/TD-01`, `TD-07`)
**Consumer:** `VideoProcessor`, somente no processo worker (per `phase-03-videos/TD-04`)
**Trigger:** upload concluído com tamanho conferido, ou reprocessamento pedido pelo dono
**Delivery semantics:** at-least-once; o processamento é idempotente (ignora vídeo que não está em `processing`; a thumbnail sobrescreve a mesma chave)
**Retry:** `attempts: 3`, `backoff: { type: 'exponential', delay: 5000, jitter: 0.5 }`; falha permanente lança `UnrecoverableError`. Backoff inicial de 5s _(confirmado pelo usuário na revisão do plano)_
**Retenção:** `removeOnComplete: true`; jobs falhos ficam na fila e são removidos pelo `reprocess`
**Redis:** `maxmemory-policy noeviction`

#### Transições de status

| De | Para | Quem | Quando |
|----|------|------|--------|
| — | draft | API | `POST /videos` |
| draft | processing | API | Conclusão do upload |
| draft | error | API | `UPLOAD_SIZE_MISMATCH` |
| draft | (removido) | API | `DELETE /videos/{id}/upload` |
| processing | ready | Worker | Metadados e thumbnail gravados |
| processing | error | Worker | Falha permanente ou tentativas esgotadas |
| error | processing | API | `reprocess` |

---

## Dependency Map

```
Raízes (sem dependências): SI-03.1, SI-03.3, SI-03.13

SI-03.1
└── SI-03.2 (infra e entrypoint do worker)

SI-03.1 + SI-03.2
├── SI-03.4 (storage)
└── SI-03.5 (queue)

SI-03.2
└── SI-03.10 (media)

SI-03.3 + SI-03.4 + SI-03.5
└── SI-03.6 (POST /videos)
    ├── SI-03.7 (retomada)
    │   └── SI-03.12 (reprocess; também SI-03.5)
    └── SI-03.8 (conclusão; também SI-03.5)
        └── SI-03.9 (cancelamento)

SI-03.2 + SI-03.3 + SI-03.4 + SI-03.5 + SI-03.10
└── SI-03.11 (worker)

SI-03.4 + SI-03.6 + SI-03.13
└── SI-03.14 (recurso do vídeo)
    └── SI-03.15 (stream/download)

SI-03.9 + SI-03.11 + SI-03.12 + SI-03.15
└── SI-03.16 (OpenAPI, fluxo completo, README)
```

Ordem linear: SI-03.1 → SI-03.2, SI-03.3 → SI-03.4, SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11 → SI-03.12 → SI-03.13 → SI-03.14 → SI-03.15 → SI-03.16

---

## Deliverables

- [ ] Armazenamento de vídeos e thumbnails em dois buckets privados (MinIO local)
- [ ] Fila BullMQ + Redis e worker em container separado, iniciado pelo `docker compose up -d` _(confirmado pelo usuário na revisão do plano)_
- [ ] Upload multipart direto ao storage, até 10.000.000.000 bytes, com retomada, cancelamento e reprocessamento
- [ ] Upload de um arquivo próximo de 10GB verificado manualmente uma vez (os testes automatizados usam arquivos pequenos) _(confirmado pelo usuário na revisão do plano)_
- [ ] Rascunho criado automaticamente no início do upload
- [ ] Extração de duração e metadados e geração de thumbnail
- [ ] URL única por vídeo (`/videos/{id}` com ID curto)
- [ ] Streaming por Range e download por URL pré-assinada
- [ ] `openapi.json` e `README.md` atualizados
- [ ] Testes unitários e de integração passam (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E passam (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] TypeScript compila (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passa (`docker compose exec nestjs-api npm run lint`)
- [ ] Build passa (`docker compose exec nestjs-api npm run build`)

**Fora do escopo** (registrado em `context.md`): frontend; visibilidade público/unlisted (Fases 04/05); expiração de drafts após 30 dias; remoção de vídeo em `error` (sem fase definida); provisionamento da infraestrutura S3 de produção (aqui apenas documentado) _(confirmado pelo usuário na revisão do plano)_.

**Limitação conhecida:** MKV com codecs aceitos para WebM é aceito, porque o `ffprobe` reporta `matroska,webm` para os dois (SI-03.10) _(confirmado pelo usuário na revisão do plano)_.

**Advisories do `validation.md`:**

- ADV-2 — tratado em SI-03.8 (critério de aceite e teste E2E)
- ADV-4 — tratado em SI-03.15 (presigner citado); o texto de `TD-06` não foi alterado
- ADV-5 — tratado em SI-03.8 (detecção pelo `CompleteMultipartUpload` e teste de integração)
