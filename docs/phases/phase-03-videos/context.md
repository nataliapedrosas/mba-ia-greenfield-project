---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-17T08:36:51-04:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T21:09:47-04:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-17T08:57:04-04:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-17T08:57:04-04:00"
  docs/phases/phase-02-auth/context.md: "2026-12-17T08:57:04-04:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-17T08:57:04-04:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-17T08:57:04-04:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-20T11:56:26-04:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-20T21:10:10-04:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:**

- `next-frontend/` — fase é backend-only: "não haverá alteração de código, configuração ou interface frontend nesta fase" _(fonte: `docs/decisions/technical-decisions-phase-03-videos.md`, nota de contexto no cabeçalho do documento)_.
- Visibilidade pública/unlisted do vídeo — "Visibilidade público/unlisted fica para as Fases 04/05" _(fonte: TD-06, Contexto/Decision)_.
- Expiração automática de drafts abandonados (>30 dias) — "expiração após 30 dias é melhoria futura fora do escopo desta fase" _(fonte: TD-08, Recommendation/Decision)_.
- Remoção de vídeo em `error` — "Limitação conhecida, fora do escopo da Fase 03"; `docs/project-plan.md` não atribui a exclusão de vídeos a nenhuma fase _(fonte: TD-08, Revisions)_.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:**

- `nestjs-project/` — "escopo exclusivo desta fase: endpoints/contrato da API, persistência do rascunho, storage, fila e worker" _(fonte: `docs/decisions/technical-decisions-phase-03-videos.md`, bloco "Subprojects in scope")_.

**Deferred subprojects:**

- `next-frontend/` — "não haverá alteração de código, configuração ou interface frontend nesta fase" _(fonte: `docs/decisions/technical-decisions-phase-03-videos.md`, nota de contexto no cabeçalho do documento)_.

**Sequencing notes:** Depende de: Fase 01, Fase 02. Upload de arquivos grandes sem travar o sistema, processamento automático do vídeo e geração de URL única.

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta — Depende de: Fase 01
- **Phase 04:** Gerenciamento de Vídeos e Canal — Depende de: Fase 02, Fase 03

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Tecnologia da fila de processamento | decided | A (BullMQ + Redis) | `@nestjs/bullmq` 11.0.5, `bullmq` 6.9.0, `ioredis` 6.1.1, `redis:8.2.7-alpine` |
|     └─ Last revision: 2026-12-20 — A fila passa a usar `bullmq` 6.9.0, com `ioredis` 6.1.1 instalado à parte | | | | | | |
| phase-03-videos/TD-02 | phase | Backend | Protocolo de upload grande e pré-cadastro do rascunho | decided | A (multipart direto; URLs pré-assinadas) | `@aws-sdk/client-s3` 3.1194.0, `@aws-sdk/s3-request-presigner` 3.1194.0 |
|     └─ Last revision: 2026-12-20 — Versão do `@aws-sdk/s3-request-presigner` (3.1194.0); antes: limites do corpo da conclusão (`parts` 1 a 96), ordem completa da conclusão (410 só com multipart e objeto ausentes) e lista de partes recusada (422 `INVALID_UPLOAD_PARTS`) | | | | | | |
| phase-03-videos/TD-03 | phase | Backend | Buckets, endpoints assinados e storage local | decided | A (MinIO Bitnami Legacy; 2 buckets) | `@aws-sdk/client-s3` 3.1194.0, `redis:8.2.7-alpine`, `bitnamilegacy/minio:2025.7.23-debian-12-r5`, `rustfs/rustfs:1.1.0` (fallback) |
|     └─ Last revision: 2026-12-20 — Chave do original passa a ser `videos/{videoId}/source` | | | | | | |
| phase-03-videos/TD-04 | phase | Backend | Código/entrada do worker e processamento FFmpeg | decided | A (mesma codebase; entrypoint worker; `spawn`) | `node:child_process` (built-in), FFmpeg/ffprobe via base-image package |
| phase-03-videos/TD-05 | phase | Backend | Identificador e URL pública única do vídeo | decided | A, revisada (UUID interno; ID curto na URL) | — |
|     └─ Last revision: 2026-12-20 — A URL pública passa a usar um ID curto de 11 caracteres base64url, gerado com `node:crypto`, com constraint única e nova tentativa em colisão | | | | | | |
| phase-03-videos/TD-06 | phase | Backend | Streaming por Range e download | decided | A (presigned GET + access policy) | AWS SDK for JavaScript v3 3.1194.0 |
|     └─ Last revision: 2026-12-20 — `thumbnailUrlExpiresAt` no recurso do vídeo; antes: nome do arquivo no download, recurso do vídeo e rotas `stream`/`download` | | | | | | |
| phase-03-videos/TD-07 | phase | Backend | Estados do processamento e falhas | decided | A (estados persistidos; retry limitado) | BullMQ 6.9.0 |
|     └─ Last revision: 2026-12-20 — Recusa e sucesso de `POST /videos/{id}/reprocess` (422 `VIDEO_NOT_REPROCESSABLE`) | | | | | | |
| phase-03-videos/TD-08 | phase | Backend | Limpeza de multipart abandonado e rascunhos sem objeto | decided | C (abort explícito + MinIO stale cleanup + S3 lifecycle) | — |
|     └─ Last revision: 2026-12-20 — O cancelamento de draft com o objeto presente também apaga `videos/{videoId}/source` (`DeleteObject`); antes: limitação do vídeo em `error` sem rota de remoção | | | | | | |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-08 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-07 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04, phase-03-videos/TD-07 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-05 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-06 |
| Download do vídeo pelo usuário | phase-03-videos/TD-06 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** oferece a integração NestJS mais direta e recursos de retry já alinhados ao worker separado da arquitetura; o custo de adicionar Redis ao Compose é explícito e limitado. Configurar Redis com `maxmemory-policy noeviction`: a documentação BullMQ recomenda essa política porque eviction de chaves pode corromper o estado da fila e `noeviction` é a configuração que garante o comportamento correto. A documentação consultada via Context7 na pesquisa original veio da versão 5.81.5; confirmar a documentação correspondente à versão instalada ao implementar. A opção B pode ser reconsiderada se evitar um broker for prioridade operacional, depois de validar a compatibilidade das versões.

**Libraries:** `@nestjs/bullmq` 11.0.5 (candidato para Nest 11), `bullmq` 6.9.0 + `ioredis` 6.1.1 (revisado — ver Revision de 2026-12-20 em TD-01; candidatos; versão instalada: nenhuma), imagem Redis `redis:8.2.7-alpine` (tag existente consultada; serviço Compose ainda inexistente; configurar `maxmemory-policy noeviction`).

**Revisions:**

- 2026-12-20 — A fila passa a usar `bullmq` 6.9.0 (no lugar de 5.81.6, também onde TD-07 o cita), com `ioredis` 6.1.1 instalado à parte, por ser peer opcional na 6. Rationale: as `devDependencies` do `@nestjs/bullmq` 11.0.5 usam `bullmq` 6.0.9 (`npm view`), ou seja, a integração é desenvolvida com a major 6. Origem: revisão pedida pelo usuário após a verificação das versões em `library-refs.md`.

### phase-03-videos/TD-02

**Recommendation:** satisfaz a restrição de não transportar o arquivo pela API e permite retomar apenas partes falhas. No início, a API valida o tamanho declarado (positivo e até 10.000.000.000 bytes, interpretação decimal recomendada para "10GB") antes de criar o rascunho e o multipart. Na conclusão, completa o multipart, faz `HeadObject` e compara o tamanho real com o declarado e o limite antes de enfileirar. A conclusão é idempotente: usa `jobId = videoId`; repetição retorna o estado existente e não cria outro job. A documentação AWS confirma multipart com partes independentes e URLs pré-assinadas sem credenciais do cliente; AWS SDK v3 3.1194.0 é o candidato consultado, não dependência existente.

**Libraries:** `@aws-sdk/client-s3` 3.1194.0 e `@aws-sdk/s3-request-presigner` 3.1194.0 (revisado — ver Revision de 2026-12-20 em TD-02; candidatos; não instalados).

**Revisions:**

- 2026-12-20 — Contrato de retomada: parte fixa de 100 MiB (a última pode ser menor; ~96 partes em 10GB), URL de parte válida por 1h, `POST /videos/{id}/upload/part-urls` reemite URLs e `GET /videos/{id}/upload/parts` lista as partes já enviadas via `ListParts` (S3 é a fonte; partes não são persistidas no banco). Ambos só para o dono. Rationale: retomar sem estado extra no banco. Origem: AMB-1 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Divergência de tamanho no `HeadObject` da conclusão: a API apaga o objeto, o vídeo passa de `draft` a `error` com código de falha, responde 422 e não enfileira. Esse erro não é reprocessável; o dono recomeça com um novo vídeo. Rationale: sem objeto órfão no storage e falha visível ao dono. Origem: AMB-4 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Rate limit: as rotas de vídeo sobrepõem o limite global (10 req/60s) com `@Throttle()` de 100 req/60s. O `ThrottlerGuard` registrado como `APP_GUARD` no `AuthModule` vale para a API inteira. Rationale: proteger contra abuso sem travar upload nem reprodução. Origem: IC-1 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Multipart expirado na retomada e na conclusão: `POST /videos/{id}/upload/part-urls` (que passa a consultar `ListParts` antes de assinar, pois assinar não consulta o storage), `GET /videos/{id}/upload/parts` e a conclusão respondem 410 com código `upload_expired`; o vídeo continua `draft`, e o dono cancela com `DELETE /videos/{id}/upload` e recomeça com um novo vídeo. A conclusão primeiro confere se já foi feita: vídeo fora de `draft` devolve o estado existente; vídeo em `draft` sem multipart, mas com o objeto presente (`HeadObject`), segue para a verificação de tamanho e o enfileiramento. Rationale: sem estado novo no banco e sem confundir conclusão repetida com expiração. Origem: AMB-5 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Código do 410 em UPPER_SNAKE_CASE (substitui `upload_expired` da Revision anterior): `UPLOAD_EXPIRED`, emitido por uma `UploadExpiredException extends DomainException` (status 410) e devolvido no campo `error` pelo `DomainExceptionFilter`, como os demais códigos de `domain.exception.ts`. Rationale: um único formato de código no campo `error` para os clientes. Origem: IC-7 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Pré-condição de status em `POST /videos/{id}/upload/part-urls` e `GET /videos/{id}/upload/parts`: com o vídeo fora de `draft` (`processing`, `ready` ou `error`) respondem 409 `INVALID_VIDEO_STATUS` (`InvalidVideoStatusException extends DomainException`, status 409), sem consultar o `ListParts`. Ordem das checagens: dono (404 para os demais, como em TD-06), status (409), `ListParts` (410 `UPLOAD_EXPIRED`). Assim o 410 só significa multipart expirado em vídeo `draft`. A mesma exceção vale para `DELETE /videos/{id}/upload` (TD-08) e `POST /videos/{id}/reprocess` (TD-07). Rationale: erro que corresponde ao estado do vídeo e uma regra única para as rotas de upload. Origem: AMB-7 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Código do 422 da divergência de tamanho: `UploadSizeMismatchException extends DomainException` (status 422), código `UPLOAD_SIZE_MISMATCH` no campo `error`, o mesmo valor gravado como `failure_code` do vídeo (catálogo em TD-07). Rationale: a Revision de divergência definia o status, mas não o código. Lacuna L1. Origem: AMB-8 (`validation.md`), a lacuna L1 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Contratos de início e conclusão. `POST /videos` cria o draft e inicia o multipart; responde 201 com `{ id, status, partSize, partCount }`: `id` é o ID curto público (TD-05), `status` é `draft`, `partSize` é 104857600 (100 MiB) e `partCount` é o número de partes do tamanho declarado. O `UploadId` do S3 e o UUID interno não são expostos, e as URLs de parte vêm de `POST /videos/{id}/upload/part-urls`. `POST /videos/{id}/upload/complete`, só para o dono, recebe `{ parts: [{ partNumber, etag }] }` e responde 202 com `{ id, status }`, com `status` `processing`; a conclusão repetida responde 202 com o estado existente (Revision de multipart expirado). Rationale: o corpo mínimo que os TDs já preveem (ID público, partSize, partes, status, `PartNumber` + `ETag`), sem campos novos. Os corpos de `part-urls` e `parts` seguem fora desta Revision. Origem: AMB-8 (`validation.md`), a lacuna L2 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Validação no início do upload: o corpo de `POST /videos` é um DTO validado pelo `ValidationPipe` global de `main.ts` (`whitelist`, `forbidNonWhitelisted`, `transform`). MIME fora de `video/mp4` e `video/webm`, e tamanho declarado não inteiro, não positivo ou acima de 10.000.000.000 bytes respondem 400 no formato do `ValidationExceptionFilter`, sem `DomainException` nova. Nomes propostos dos campos do DTO: `mimeType` e `sizeBytes`. Rationale: reaproveita a validação existente. Lacuna L3. Origem: AMB-8 (`validation.md`), a lacuna L3 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Título do vídeo: o DTO de `POST /videos` ganha `title`, obrigatório, string aparada nas pontas (`@Transform` com `trim`, aplicado antes das validações pela opção `transform: true` do `ValidationPipe` global), não vazio após o trim, com no máximo 50 caracteres, validado pelo `ValidationPipe` global com 400 (nomes `mimeType` e `sizeBytes` do DTO aprovados pelo usuário). A coluna `title` é `varchar(50)` não nula. `title` entra em todas as respostas que devolvem o vídeo: `POST /videos` (201), `POST /videos/{id}/upload/complete` (202), `POST /videos/{id}/reprocess` (202) e o recurso do vídeo (TD-06). Rationale: o enunciado exige título na entidade. O limite de 50 segue o único padrão de texto legível já usado nas entidades: `name` e `nickname` do canal são `varchar(50)` em `nestjs-project/src/channels/entities/channel.entity.ts` (Fase 02); os demais `varchar` do código são e-mail, hashes e tokens, e `@MaxLength(128)` só vale para senhas (`auth/dto/register.dto.ts`). A Fase 01 não tem entidades. O limite é uma constante do DTO e da coluna e pode ser revisto. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Corpos de retomada. `POST /videos/{id}/upload/part-urls` recebe `{ partNumbers: number[] }` (inteiros de 1 a 96, sem repetição, de 1 a 96 itens; 96 é `ceil(10.000.000.000 / 104.857.600)`, o máximo de partes com a parte fixa de 100 MiB) e responde 200 com `{ parts: [{ partNumber, url, expiresAt }] }`, com `url` a URL pré-assinada da parte e `expiresAt` o instante de expiração em ISO 8601 (1h, como já decidido). `GET /videos/{id}/upload/parts` responde 200 com `{ parts: [{ partNumber, etag, size }] }`, com as partes já enviadas segundo o `ListParts`, em ordem crescente de `partNumber`; 96 partes cabem em uma única página do `ListParts`, então não há paginação. O DTO é validado pelo `ValidationPipe` global (400 no formato do `ValidationExceptionFilter`). A API não compara os números pedidos com o `partCount` do vídeo; uma parte além do `partCount` aparece como divergência de tamanho na conclusão (422 `UPLOAD_SIZE_MISMATCH`). A ordem de checagens da Revision de pré-condição de status (dono 404, status 409, `ListParts` 410) continua valendo. Rationale: corpo mínimo para retomar o envio, sem estado novo no banco. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Rate limit em todo o controller: o `@Throttle()` de 100 req/60s é aplicado no nível da classe do controller de vídeos e vale para todas as suas rotas (início, conclusão, `part-urls`, `parts`, cancelamento, `reprocess`, recurso do vídeo, streaming e download), sem exceção por rota; não há `@SkipThrottle()` nelas. Complementa a Revision de rate limit. Rationale: uma regra única e verificável por rota. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Limite do título: `title` passa a ter no máximo 100 caracteres e a coluna `title` passa a `varchar(100)` (substitui os 50 da Revision de título). É decisão do usuário, com referência no limite usado por plataformas de vídeo, e não segue o padrão `varchar(50)` de `name`/`nickname` do canal (`channels/entities/channel.entity.ts`). O restante da Revision de título (obrigatório, aparado, não vazio, 400 pelo `ValidationPipe`, presente nas respostas do vídeo) não muda. Rationale: 50 caracteres é curto para um título de vídeo. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Lista de partes recusada na conclusão: se o S3 recusar o `CompleteMultipartUpload` por causa da lista de partes (`InvalidPart`, `InvalidPartOrder` ou `EntityTooSmall`; nomes dos erros a confirmar na implementação), `POST /videos/{id}/upload/complete` responde 422 `INVALID_UPLOAD_PARTS` (`InvalidUploadPartsException extends DomainException`, status 422). O vídeo continua `draft` e o multipart não é abortado, para o cliente corrigir a lista e repetir; nenhum `failure_code` é gravado (o catálogo de TD-07 não muda). Erros de formato do corpo (`parts` ausente, `partNumber` ou `etag` inválidos) continuam 400 pelo `ValidationPipe`. Ordem da conclusão: dono (404), vídeo fora de `draft` (estado existente, 202), multipart expirado (410 `UPLOAD_EXPIRED`), `CompleteMultipartUpload` (422 `INVALID_UPLOAD_PARTS`), `HeadObject` (422 `UPLOAD_SIZE_MISMATCH` ou enfileiramento). Rationale: distinguir lista de partes corrigível (`INVALID_UPLOAD_PARTS`) de divergência de tamanho, que é terminal. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Ordem completa da conclusão, com a retomada após queda entre o S3 e o banco (substitui a "Ordem da conclusão" da Revision de lista de partes recusada): `POST /videos/{id}/upload/complete` checa, nesta ordem: (1) dono, 404 para os demais (TD-06); (2) vídeo fora de `draft`, 202 com o estado existente; (3) multipart inexistente (`NoSuchUpload`): `HeadObject`, com objeto presente seguindo para (5) e objeto ausente respondendo 410 `UPLOAD_EXPIRED`; (4) multipart existente: `CompleteMultipartUpload`, com 422 `INVALID_UPLOAD_PARTS` se o S3 recusar a lista de partes (Revision de lista de partes recusada); (5) `HeadObject` com a checagem de tamanho, 422 `UPLOAD_SIZE_MISMATCH` na divergência (Revision de divergência de tamanho); (6) enfileiramento, 202 com `status` `processing`. O 410 só vale, portanto, com multipart e objeto ausentes; no caminho (3) com objeto presente a lista `parts` não é usada. Preserva a conclusão idempotente e consolida a Revision de multipart expirado, que já previa o `HeadObject` para o draft sem multipart. Rationale: o `CompleteMultipartUpload` teve sucesso no S3, a API caiu antes de gravar `processing` e o dono repete a conclusão: o vídeo segue `draft`, o `UploadId` não existe mais e o objeto está presente; sem o `HeadObject` antes do 410, o dono só conseguiria cancelar um upload já completo. Origem: IC-9 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Limites do corpo de `POST /videos/{id}/upload/complete`: `parts` com 1 a 96 itens, e `partNumber` inteiro de 1 a 96 sem repetição entre os itens, como em `part-urls` (96 é `ceil(10.000.000.000 / 104.857.600)`). O DTO é validado pelo `ValidationPipe` global, com 400 no formato do `ValidationExceptionFilter`, antes de qualquer checagem da ordem da conclusão. Os demais erros de formato (`etag` inválido) seguem 400, como na Revision de lista de partes recusada. Rationale: limites explícitos para o `/plan-build` e para o teste E2E, sem depender do S3 para recusar uma lista fora da faixa. Origem: ADV-3 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Versão do presigner: `@aws-sdk/s3-request-presigner` 3.1194.0, a mesma de `@aws-sdk/client-s3` (versão fixada em `library-refs.md`; candidato, não instalado). Rationale: as duas bibliotecas do AWS SDK v3 ficam na mesma versão, e o TD-02 e o Decisions Index deixam de citar o presigner sem versão. Origem: ADV-1 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

### phase-03-videos/TD-03

**Recommendation:** manter MinIO conforme o enunciado e `software-arch.mermaid`, usando `bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20`. O pull foi confirmado pelo usuário e o mesmo RepoDigest consta na imagem local. `MINIO_DEFAULT_BUCKETS=video-originals,video-thumbnails` cria os buckets na inicialização, sem container separado de bootstrap; não definir `MINIO_SKIP_CLIENT=yes`, pois isso desabilita o cliente que cria os buckets. Configurar CORS em desenvolvimento com o comportamento padrão MinIO (origins `*`) é aceito nesta fase. Em produção, usar S3 e aplicar `BucketCORS` nos buckets com origins explícitos. A imagem é legada, sem atualizações ou suporte e pode ser removida; esse risco é aceito apenas para desenvolvimento local, já que produção usa S3. Se a imagem deixar de estar disponível, usar RustFS `rustfs/rustfs:1.1.0`. API e worker usam hostname Compose `minio`; assinaturas para o browser são geradas com o host público desde o início, pois o host faz parte da assinatura SigV4. Manter origens/headers necessários na configuração CORS de produção, incluindo exposição de `ETag` para multipart e headers de Range. Manter dados em volume Docker. Redis usa `redis:8.2.7-alpine` e `maxmemory-policy noeviction`. Para cada ambiente, manter endpoint interno para API/worker `http://minio:9000` localmente e endpoint público de assinatura para browser (por exemplo `http://localhost:9000` em desenvolvimento e hostname HTTPS público em produção). O presigner deve gerar a assinatura já com o host público; não assinar com `minio:9000` e depois trocar por `localhost:9000`, porque host integra a assinatura SigV4. A resposta da API contém a URL já assinada com endpoint público. Em desenvolvimento, aceitar o CORS padrão do MinIO (origins wildcard). Em produção S3, configurar CORS por bucket com `BucketCORS`, origins autorizadas, métodos e headers necessários e exposição de `ETag`, `Accept-Ranges`, `Content-Range` e `Content-Length`. Multipart precisa expor `ETag` para o cliente devolver `PartNumber` + `ETag` na conclusão.

**Libraries:** AWS SDK for JavaScript v3 `@aws-sdk/client-s3` 3.1194.0 (candidato; não instalado); Redis `redis:8.2.7-alpine`; storage local `bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20` (pull confirmado pelo usuário); alternativa `rustfs/rustfs:1.1.0`.

**Revisions:**

- 2026-12-20 — Testes de storage rodam contra o MinIO do Compose; não há adapter de filesystem. O guia `testing-guide-nestjs-project` foi atualizado. Rationale: multipart, URLs pré-assinadas, `HeadObject` e Range só são exercitados por um S3 real. Origem: IC-3 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — O endpoint público de assinatura vem de variável de ambiente; nos testes dentro do container ele é sobrescrito para `http://minio:9000` (`localhost:9000` segue como valor de desenvolvimento para o navegador). Os testes não exercitam o valor `localhost`. Rationale: dentro do container `localhost` é o próprio container; o mesmo código de assinatura é usado, sem truque de rede. Origem: IC-5 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Chave do original passa a ser `videos/{videoId}/source` no bucket `video-originals` (substitui `videos/{videoId}/{uploadId}/source`); a thumbnail segue `videos/{videoId}/thumbnail.jpg` em `video-thumbnails`. `{videoId}` é o UUID interno, não o ID curto público. O `UploadId` do S3 fica salvo no banco e não entra na chave. Rationale: o `UploadId` só existe depois de `CreateMultipartUpload`, que já exige a chave, e há um único original por vídeo. Origem: AMB-6 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

### phase-03-videos/TD-04

**Recommendation:** mesma codebase com processo/container independente, arquivo temporário e `child_process.spawn`. Use o nome Compose do serviço de storage para buscar o objeto e faça stream para disco, sem bufferizar 10GB. Reservar espaço temporário para um objeto de até 10GB por job concorrente, além das saídas geradas; remover arquivos temporários em bloco de limpeza `finally` tanto após sucesso quanto após falha, inclusive na recuperação de jobs retryáveis. `spawn` aceita argumentos em array, executa assincronamente e permite observar streams/exit code; não use shell interpolation. Para thumbnail, amostrar frames no intervalo de 10% a 90% da duração e escolher um frame representativo via filtro `thumbnail`; se o vídeo for curto demais para essa janela, usar o frame central. Gravar JPEG. Instalar ffmpeg/ffprobe pelo gerenciador de pacotes da imagem base Debian e registrar a versão efetivamente instalada no build (`ffmpeg -version`); não fixar 9.1.

**Libraries:** `node:child_process` (Node.js built-in; backend image `node:25.6.0-slim`); FFmpeg/ffprobe via base-image package (exact version not fixed here).

### phase-03-videos/TD-05

**Recommendation:** garante unicidade sem acoplar rota a título e escala entre instâncias sem coordenação; um UUID não substitui checagens de autorização/status. Slug legível pode ser adicionado depois como informação não canônica, se necessário.

**Libraries:** —

**Revisions:**

- 2026-12-20 — A URL pública passa a usar um ID curto: 11 caracteres base64url gerados com `node:crypto`, com constraint única e nova tentativa em colisão. O UUID continua como chave interna. Nas rotas `/videos/{id}`, `{id}` é o ID curto. Rationale: `docs/project-plan.md` §4 pede URL "curta e única". Origem: IC-2 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

### phase-03-videos/TD-06

**Recommendation:** mantém a API no plano de emissão e deixa o tráfego volumoso no storage. GET deve aceitar Range e devolver 206/`Content-Range`; download inclui `Content-Disposition: attachment`. Só emitir URLs de mídia para status `ready`, aplicando a política de acesso abaixo e as regras de visibilidade das fases posteriores.

**Política de acesso (decisão do usuário, 2026-12-19):** o dono autenticado do canal pode consultar o registro/metadados do vídeo em qualquer status (`draft`, `processing`, `ready`, `error`), mas streaming e download só estão disponíveis quando o vídeo está `ready`. Qualquer outro usuário — autenticado ou anônimo — só acessa o vídeo (metadados, streaming ou download) quando está `ready`; nos demais status a API retorna 404 sem revelar que o vídeo existe. Download segue as mesmas regras de acesso do streaming. Visibilidade público/unlisted é escopo das Fases 04/05 (ver `## Scope` → "Out of scope").

**Libraries:** AWS SDK for JavaScript v3 3.1194.0 (candidato; não instalado).

**Revisions:**

- 2026-12-20 — Autenticação opcional: um novo decorator marca as rotas públicas que distinguem o dono. Sem token a requisição segue anônima; token válido preenche `request.user`; token inválido ou expirado responde 401. `@Public()` mantém o comportamento atual. Rationale: uma rota por recurso, reutilizável nas próximas fases, e o 401 evita que o dono com token expirado receba um 404 confuso. Origem: DG-1 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Campo `failureCode` na resposta do vídeo: só o dono o recebe, e apenas com o vídeo em `error` (valor do catálogo de `failure_code`, TD-07); para os demais usuários o campo não aparece. Rationale: o dono vê a causa e decide entre `reprocess` e um novo vídeo, sem expor a falha a terceiros (que já recebem 404 fora de `ready`). Lacuna L5. Origem: AMB-8 (`validation.md`), a lacuna L5 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Rotas de mídia: `GET /videos/{id}/stream` e `GET /videos/{id}/download` (`{id}` é o ID curto) respondem 200 com `{ url, expiresAt }`, sem redirect; `url` é a URL GET pré-assinada do original (`videos/{videoId}/source`, assinada com o endpoint público de TD-03) e `expiresAt` é ISO 8601. Streaming expira em 6h, porque o player faz várias requisições Range durante a reprodução e todas precisam da URL válida. Download expira em 1h, porque a assinatura só é conferida no início da transferência; a URL assinada leva `ResponseContentDisposition` `attachment`. Política de acesso desta decisão: só `ready` (404 caso contrário, também para o dono), com autenticação opcional (401 para token inválido). Rationale: a API só emite a URL e o tráfego volumoso fica no storage. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Recurso do vídeo: `GET /videos/{id}` responde 200 com `{ id, title, status, failureCode, duration, width, height, videoCodec, audioCodec, container, sizeBytes, createdAt, updatedAt, thumbnailUrl }`. `id` é o ID curto público. `failureCode` só aparece para o dono e só em `error`. Os metadados de AMB-3 (`duration` em segundos, `width`, `height`, `videoCodec`, `audioCodec`, `container`, `sizeBytes`) são `null` até `ready`, e `audioCodec` também é `null` em vídeo sem áudio. `createdAt` e `updatedAt` são ISO 8601. `thumbnailUrl` é a URL GET pré-assinada de `videos/{videoId}/thumbnail.jpg` (`video-thumbnails`, endpoint público de TD-03), `null` fora de `ready`, válida por 1h (a imagem é carregada na renderização e a assinatura só é conferida no início de cada requisição, como no download). A política de acesso de TD-06 vale: o dono vê o recurso em qualquer status e os demais só em `ready` (404 caso contrário). Rationale: um recurso único que o player e a futura interface consomem sem rota extra para a thumbnail. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Nome do arquivo no download: o `ResponseContentDisposition` da URL de `GET /videos/{id}/download` é `attachment; filename="<ascii>.<ext>"; filename*=UTF-8''<utf8-codificado>.<ext>` (RFC 5987, atualizada pela RFC 8187). O nome-base vem de `title`: caracteres inválidos em nome de arquivo (`\ / : * ? " < > |` e caracteres de controle) são removidos, espaços repetidos viram um só, e as pontas são aparadas; se nada sobrar, o nome-base é `video`. `filename*` leva o nome em UTF-8 com percent-encoding (`encodeURIComponent`, mais `' ( ) *`). `filename` é o fallback ASCII: o título é normalizado em NFD, as marcas de acento são removidas e qualquer outro caractere não ASCII vira `_`. A extensão deriva do `container` persistido: `.webm` se o valor do `ffprobe` contiver `webm`, `.mp4` se contiver `mp4` (são os dois formatos aceitos). Com o título limitado a 100 caracteres, o cabeçalho tem tamanho previsível. Rationale: o arquivo baixado leva o nome do vídeo, e títulos com acentos funcionam em clientes com e sem suporte a `filename*`. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Expiração da thumbnail no recurso do vídeo: `GET /videos/{id}` ganha `thumbnailUrlExpiresAt` (ISO 8601; `null` fora de `ready`, como `thumbnailUrl`), com o mesmo instante de expiração da URL (1h). Segue o padrão do `expiresAt` de `stream` e `download`. Rationale: o cliente sabe quando buscar o recurso de novo, sem depender de um erro do storage. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.

### phase-03-videos/TD-07

**Recommendation:** mantém os estados solicitados pelo produto e recupera erros transitórios sem reprocessamento sem fim. Como valor inicial a confirmar na implementação, usar três tentativas totais com backoff exponencial e jitter; classificar mídia inválida como falha permanente se o worker conseguir detectá-la. Registrar código/mensagem sanitizada, preservar detalhe técnico nos logs e permitir reenqueue explícito. O número de tentativas e os tempos são parâmetros recomendados, não requisitos do plano.

**Libraries:** BullMQ 6.9.0 + `ioredis` 6.1.1 (revisado — ver Revision de 2026-12-20 em TD-01; candidatos; versão instalada: nenhuma).

**Revisions:**

- 2026-12-20 — Reenqueue: o worker remove o job anterior, se existir (`job.remove()`), e a API/fila adiciona de novo com o mesmo `jobId = videoId`, com as tentativas zeradas. Rationale: o BullMQ ignora `add` com `jobId` ainda existente. Origem: IC-4 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Formatos aceitos: MP4 (H.264, áudio AAC) e WebM (VP8/VP9/AV1, áudio Opus/Vorbis); vídeo sem áudio é aceito. O MIME declarado (`video/mp4`, `video/webm`) é validado no início do upload e container/codecs via `ffprobe` no worker. Formato fora da lista é falha permanente. Rationale: sem transcodificação, o original precisa tocar no navegador. Origem: AMB-2 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Metadados persistidos: duração, largura, altura, codec de vídeo, codec de áudio (nulo sem áudio), container e tamanho em bytes. Rationale: cobre o player e a validação de codecs com colunas tipadas. Origem: AMB-3 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Gatilho do reenqueue: `POST /videos/{id}/reprocess`, só para o dono, com o vídeo em `error` e o objeto presente; falhas permanentes (mídia inválida, divergência de tamanho) são recusadas. Rationale: testável por E2E e sem acesso ao servidor. Origem: AMB-4 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Reenqueue executado pela API (substitui a remoção pelo worker descrita na primeira Revision de reenqueue): `POST /videos/{id}/reprocess` muda `error → processing` com update condicional, depois faz `getJob` + `remove` + `add` com o mesmo `jobId = videoId`. Se `remove()` falhar porque o job ainda está travado pelo worker, a API volta o vídeo para `error` e responde 409. Rationale: o gatilho está na API e o worker não tem como saber do pedido. Origem: IC-6 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Erros de `POST /videos/{id}/reprocess`: vídeo fora de `error` responde 409 `INVALID_VIDEO_STATUS` (`InvalidVideoStatusException`, mesma exceção de TD-02); o 409 do `remove()` com o job travado pelo worker usa o código `VIDEO_JOB_LOCKED` (`VideoJobLockedException extends DomainException`, status 409), para o cliente distinguir "estado errado" de "tente de novo mais tarde". Rationale: o código existente (UPPER_SNAKE_CASE, `domain.exception.ts`) separa dois conflitos com o mesmo status. Origem: AMB-7 e IC-6 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Catálogo de `failure_code` (coluna anulável do vídeo, em UPPER_SNAKE_CASE, gravada quando o vídeo vai a `error`, substituída na falha seguinte e anulada em `ready`). Permanentes: `UPLOAD_SIZE_MISMATCH` (gravado pela API na conclusão), `UNSUPPORTED_MEDIA_FORMAT` (container ou codec fora da lista de formatos aceitos) e `INVALID_MEDIA` (ffprobe ou thumbnail não conseguem ler o arquivo). Transitório: `PROCESSING_RETRIES_EXHAUSTED` (tentativas esgotadas). O worker grava o código, e a recusa do reprocess é decidida só por ele. Rationale: distinguir falha permanente de transitória pelo valor persistido, não pela fila. Origem: AMB-8 e AMB-4 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Recusa e sucesso de `POST /videos/{id}/reprocess` (completa as Revisions de gatilho e de erros): ordem das checagens: (1) dono, 404 para os demais (TD-06); (2) vídeo fora de `error`, 409 `INVALID_VIDEO_STATUS`; (3) `failure_code` permanente, 422 `VIDEO_NOT_REPROCESSABLE`; (4) objeto ausente no storage (`HeadObject`), o mesmo 422 `VIDEO_NOT_REPROCESSABLE`; (5) update condicional `error → processing` e `getJob` + `remove` + `add`, com 409 `VIDEO_JOB_LOCKED` se o job estiver travado. `VideoNotReprocessableException extends DomainException` (status 422). A checagem 3 vem antes da 4 e não faz I/O, então a divergência de tamanho (objeto já apagado) cai na falha permanente; a causa fica no `failureCode` do vídeo (TD-06). Sucesso: 202 com `{ id, status }`, `status` `processing`, mesmo corpo da conclusão. Rationale: um único erro para o caso em que o remédio é o mesmo (novo vídeo), distinto dos dois 409. Origem: AMB-8 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

### phase-03-videos/TD-08

**Recommendation:** combinar abort explícito na API com limpeza nativa do MinIO local (`MINIO_API_STALE_UPLOADS_EXPIRY=24h`, `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL=6h`) e lifecycle `AbortIncompleteMultipartUpload` no S3 de produção. Não configurar essa regra lifecycle no MinIO, pois o servidor não a suporta. Drafts abandonados permanecem `draft`; expiração após 30 dias é melhoria futura fora do escopo desta fase.

**Libraries:** —

**Revisions:**

- 2026-12-20 — Cancelamento: `DELETE /videos/{id}/upload`, só para o dono e com o vídeo em `draft`, aborta o multipart e remove o draft. Rationale: limpeza imediata, sem rascunho órfão. Origem: AMB-4 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Cancelamento com multipart já expirado: `DELETE /videos/{id}/upload` trata `NoSuchUpload` no abort como sucesso e remove o draft. Sem essa chamada, o vídeo continua `draft`. Rationale: o dono consegue limpar o rascunho mesmo depois da limpeza automática do storage. Origem: AMB-5 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Pré-condição de status do cancelamento: `DELETE /videos/{id}/upload` com o vídeo fora de `draft` responde 409 `INVALID_VIDEO_STATUS` (a exceção definida em TD-02), depois da checagem de dono (404 para os demais). Rationale: define o erro que a Revision de cancelamento deixava implícito e alinha as quatro rotas de upload. Origem: AMB-7 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Sucesso do cancelamento: `DELETE /videos/{id}/upload` responde 204 sem corpo. Rationale: remoção sem recurso a devolver. Lacuna L4. Origem: AMB-8 (`validation.md`), a lacuna L4 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Limitação conhecida, fora do escopo da Fase 03: um vídeo em `error` não tem rota de remoção, pois `DELETE /videos/{id}/upload` só aceita `draft`. O dono de uma falha permanente cria um novo vídeo, e o registro em `error` permanece. `docs/project-plan.md` não atribui a exclusão de vídeos a nenhuma fase: a Fase 04 trata de edição, visibilidade, rascunho → publicação e painel, e as Fases 05 a 07 não a citam. Fica registrada como pendência de planejamento, sem fase definida. Rationale: não criar rota de exclusão sem decisão de produto. Origem: AMB-8 (`validation.md`), lacuna L6 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Cancelamento de draft sem multipart, mas com o objeto presente: `DELETE /videos/{id}/upload` apaga também o objeto `videos/{videoId}/source` (`DeleteObject` no bucket `video-originals`) antes de remover o draft, e segue respondendo 204. A chamada é idempotente, então o objeto ausente não é erro. Rationale: sem objeto órfão no storage, coerente com a divergência de tamanho em TD-02, que também apaga o objeto. Origem: AMB-9 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

_Excluídos: `phase-02-auth-frontend/TD-01` a `TD-07` — escopo frontend (`next-frontend/`), fora do escopo desta fase (backend-only; ver `## Scope` → "Out of scope")._

### openapi-docs-nestjs/TD-01

**Recommendation:** Option A (`@nestjs/swagger`) — é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.

**Libraries:** `@nestjs/swagger`

**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs; documentação de operações, respostas tipadas por status e contratos de erro exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`).

### openapi-docs-nestjs/TD-02

**Recommendation:** Option C (Ambos — UI runtime + artefato estático) — o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro.

**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** Option B (Apenas em dev/staging via env flag) — alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.

**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_
- JWT auth guard is registered globally via `APP_GUARD` in `AuthModule` providers — all endpoints require authentication by default; routes opt out explicitly via the `@Public()` decorator (`SetMetadata(IS_PUBLIC_KEY, true)`, checked through `Reflector`). _(from phase 02-auth, `phase-02-auth.md` SI-02.9 — Step Implementations; phase-02-auth.md has no "Conventions to Match" section, so this is sourced directly from the SI body, not the pipeline's standard convention-propagation mechanism)_
- Rate limiting (`@nestjs/throttler`, 10 req/60s) is global: `ThrottlerGuard` is registered as `APP_GUARD` inside `AuthModule`, which applies it to every route in the app. Only `AppController` uses `@SkipThrottle()`. Video routes override the limit with `@Throttle()` at 100 req/60s (phase-03-videos/TD-02, Revisions). _(corrected by `/plan-resolve 03`, IC-1; `phase-02-auth.md` SI-02.13 and phase-02-auth/TD-08 describe it as scoped to `AuthModule`)_
- Domain services that need atomicity inject their own `Repository<Entity>` + `DataSource` and open transactions internally (e.g. `ChannelsService.createChannel` manages its own transaction); cross-service atomicity between two services' own transactions uses a compensating try/catch (one service deletes its own record on the other's failure) rather than a shared transaction manager passed between services. _(from phase 02-auth, `phase-02-auth.md` SI-02.15 — Step Implementations; same caveat as above)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | Logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma — link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | The umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

_(from the `testing-guide-nestjs-project` Skill — Feature Implementation Checklist)_

### nestjs-project

| Artifact created | Required tests | Guide |
|---|---|---|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` | `artifacts/entities.md` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract | `artifacts/services.md` |
| Service with DB only (no branching) | Integration: DB contract | `artifacts/services.md` |
| Service with configured lib (JWT, cache) | Unit: real lib with test config | `artifacts/services.md` |
| Service with side-effect dep (email, storage) | Integration: real service (Mailpit, MinIO) | `artifacts/services.md` |
| Module with configured imports | Unit: compilation test | `artifacts/modules.md` |
| Controller | E2E only — do NOT write unit tests | `artifacts/controllers.md` |
| DTO | E2E: one validation wiring test per endpoint | `artifacts/dtos.md` |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic | `artifacts/guards.md` |
| Guard (simple, delegates to Passport) | E2E only | `artifacts/guards.md` |
| Strategy (Passport) | E2E via guard | `artifacts/strategies.md` |
| Pipe (custom transformation/validation) | Unit | `artifacts/pipes.md` |
| Interceptor (response transform, logging) | Unit and/or E2E | `artifacts/interceptors.md` |
| Exception Filter | Unit + E2E | `artifacts/filters.md` |
| Middleware | E2E | `artifacts/middleware.md` |
