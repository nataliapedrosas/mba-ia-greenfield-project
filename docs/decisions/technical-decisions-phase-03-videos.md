---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-19
scope_description: "Decisões de fila, upload direto de até 10GB, organização S3-compatível, worker de vídeo, identificador único, streaming/download e ciclo de processamento para a Fase 03."
---

# Technical Decisions — Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — escopo exclusivo desta fase: endpoints/contrato da API, persistência do rascunho, storage, fila e worker.

> A Fase 03 entrega somente o contrato da API no backend. `next-frontend/` está fora do escopo: não haverá alteração de código, configuração ou interface frontend nesta fase.

> Contexto e versões: `docs/project-plan.md` define o limite de 10GB, pré-cadastro como rascunho, extração de duração/metadados, thumbnail, URL única, streaming e download. `software-arch.mermaid` fixa API Nest.js, worker FFmpeg, PostgreSQL, storage S3/MinIO e fila TBD. No backend, `nestjs-project/package.json` declara NestJS `^11.0.1` e o lockfile instala `@nestjs/common`, `@nestjs/core` e `@nestjs/platform-express` 11.1.16. `compose.yaml` contém `nestjs-api`, `db` e `mailpit`, sem Redis, MinIO ou container worker; não há dependência de fila/S3 instalada nem módulo de vídeo existente. Candidatos pesquisados, não instalados: `@nestjs/bullmq` 11.0.5 (peer range aceita Nest 11) com BullMQ 6.9.0 e `ioredis` 6.1.1 (revisado — ver Revision de 2026-12-20 em TD-01); `@aws-sdk/client-s3` 3.1194.0; imagem `redis:8.2.7-alpine`. O MinIO local escolhido pelo usuário é `bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20`; o usuário confirmou pull bem-sucedido. É uma imagem legada, sem atualizações, aceita somente para desenvolvimento local; produção usa S3. RustFS `rustfs/rustfs:1.1.0` permanece alternativa se a imagem deixar de estar disponível. FFmpeg/ffprobe serão instalados pelo pacote disponível na imagem base do worker, não se fixa FFmpeg 9.1. Fonte BullMQ foi servida pelo Context7 como v5.81.5. Fontes: [NestJS queues](https://docs.nestjs.com/techniques/queues), [BullMQ going to production](https://docs.bullmq.io/guide/going-to-production#max-memory-policy), [Redis official image tags](https://hub.docker.com/_/redis/tags), [Bitnami Legacy MinIO image](https://hub.docker.com/r/bitnamilegacy/minio), [Bitnami MinIO image tags](https://hub.docker.com/r/bitnamilegacy/minio/tags), [Bitnami MinIO bucket initialization scripts](https://github.com/bitnami/containers/blob/8f13e2e46dcdb6b30fcd7e143eaa21ddd9c06818/bitnami/minio/2023/debian-11/rootfs/opt/bitnami/scripts/minio/setup.sh), [MinIO stale multipart cleanup settings](https://docs.min.io/aistor/administration/object-lifecycle-management/lifecycle-rule-patterns/), [MinIO API defaults](https://github.com/minio/minio/blob/master/internal/config/api/api.go), [RustFS Docker image](https://hub.docker.com/r/rustfs/rustfs/tags).
>
> A arquitetura fixa o contrato S3-compatível e registra MinIO local/S3 em produção. A imagem Bitnami Legacy é usada apenas no ambiente Docker local; S3 é o storage de produção. RustFS é a alternativa local se a imagem legada deixar de estar disponível. Em chamadas entre containers, usar o nome do serviço Compose; URL enviada ao navegador precisa ser alcançável por ele e não pode ser reescrita após a assinatura.

---

## TD-01: Tecnologia da fila de processamento

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** O plano deixa a tecnologia TBD. A fila precisa desacoplar a requisição de upload do processamento pesado e permitir que o worker rode como processo/container separado. A seleção afeta infraestrutura Compose e dependências do backend. A integração NestJS documenta BullMQ com Redis e recuperação de jobs persistidos; Bull legado está em manutenção. Também há uma alternativa de fila PostgreSQL, mas adiciona acoplamento e uso do banco transacional para carga de jobs.

**Options:**

### Option A: BullMQ com Redis
BullMQ persiste jobs no Redis e permite produtores e workers em processos distintos; NestJS oferece o wrapper `@nestjs/bullmq`. Redis seria um novo serviço Compose, conectado pelo hostname do serviço.

- **Pros:** integração NestJS documentada; retentativas, backoff, concorrência e recuperação após reinício; worker pode escalar sem escalar a API.
- **Cons:** adiciona Redis à infraestrutura ainda não presente; banco da fila e PostgreSQL ficam como serviços separados a operar; API e worker precisam da mesma configuração de Redis.

### Option B: Fila em PostgreSQL (por exemplo, BullMQ PostgreSQL backend ou pg-boss)
A fila grava e reserva tarefas no PostgreSQL já usado pelo projeto. O worker compartilha o mesmo serviço `db`, sem broker adicional.

- **Pros:** menos serviço de infraestrutura local; reaproveita a persistência existente e facilita operação inicial.
- **Cons:** mistura carga de fila e dados de produto; exige validar compatibilidade da implementação com Nest 11 e com a versão PostgreSQL 17 declarada no Compose; não há integração de fila instalada nem convenção anterior no repositório.

### Option C: RabbitMQ
A API publica mensagens em um broker RabbitMQ e um consumidor separado processa os jobs. O Compose precisaria de RabbitMQ e a integração poderia usar Nest microservices ou cliente AMQP.

- **Pros:** broker dedicado com semântica de mensageria e desacoplamento entre produtor e consumidor; útil caso o sistema evolua para vários tipos de consumidores.
- **Cons:** mais infraestrutura e configuração que a necessidade atual de uma fila de processamento de vídeo; integração exige escolhas adicionais de ack, dead-letter e reentrega.

**Recommendation:** **Option A (BullMQ + Redis)** — oferece a integração NestJS mais direta e recursos de retry já alinhados ao worker separado da arquitetura; o custo de adicionar Redis ao Compose é explícito e limitado. Configurar Redis com `maxmemory-policy noeviction`: a documentação BullMQ recomenda essa política porque eviction de chaves pode corromper o estado da fila e `noeviction` é a configuração que garante o comportamento correto. A documentação consultada via Context7 na pesquisa original veio da versão 5.81.5; confirmar a documentação correspondente à versão instalada ao implementar. A opção B pode ser reconsiderada se evitar um broker for prioridade operacional, depois de validar a compatibilidade das versões.

**Decision:** A (BullMQ + Redis, com `maxmemory-policy noeviction`) — decisão do usuário em 2026-12-19.

**Libraries:** `@nestjs/bullmq` 11.0.5 (candidato para Nest 11), `bullmq` 6.9.0 + `ioredis` 6.1.1 (revisado — ver Revision de 2026-12-20 em TD-01; candidatos; versão instalada: nenhuma), imagem Redis `redis:8.2.7-alpine` (tag existente consultada; serviço Compose ainda inexistente; configurar `maxmemory-policy noeviction`).

**Revisions:**

- 2026-12-20 — A fila passa a usar `bullmq` 6.9.0 (no lugar de 5.81.6, também onde TD-07 o cita), com `ioredis` 6.1.1 instalado à parte, por ser peer opcional na 6. Rationale: as `devDependencies` do `@nestjs/bullmq` 11.0.5 usam `bullmq` 6.0.9 (`npm view`), ou seja, a integração é desenvolvida com a major 6. Origem: revisão pedida pelo usuário após a verificação das versões em `library-refs.md`.

---

## TD-02: Protocolo de upload grande e pré-cadastro do rascunho

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** Arquivos de até 10GB não devem atravessar a API. Esta fase define somente endpoints/contrato backend para iniciar, enviar e concluir, sem implementar cliente frontend. O vídeo precisa existir como rascunho antes do envio dos bytes. Multipart permite reenvio de partes sem reenviar o objeto completo, mas demanda coordenação e limpeza de uploads incompletos. A documentação existente `technical-decisions-next-frontend-config-base.md` contém `next-frontend-config-base/TD-03` e define BFF estrito; ela é contexto para o consumidor futuro, não trabalho desta fase.

**Options:**

### Option A: Multipart direto ao storage com URLs pré-assinadas por parte
O cliente chama a API; a API cria um vídeo em `draft`, inicia multipart no storage e devolve um identificador de upload e URLs curtas por parte. O cliente envia cada parte diretamente ao storage e informa à API os ETags/part numbers para conclusão; a API completa/verifica o objeto e agenda o processamento.

- **Pros:** bytes não passam pela API; falha de parte pode ser retomada isoladamente; adequada a arquivos grandes e transferência concorrente; credenciais do storage não chegam ao cliente.
- **Cons:** maior complexidade de handshake, CORS e coleta de partes órfãs; cliente precisa guardar e devolver ETags; URL pré-assinada permite uso dentro das permissões/validade assinadas.

### Option B: PUT único direto ao storage com URL pré-assinada
A API cria o rascunho e emite uma URL para um único PUT. O cliente transmite o arquivo completo ao storage e depois sinaliza conclusão.

- **Pros:** handshake e cliente mais simples; o arquivo continua sem passar pela API.
- **Cons:** uma interrupção exige repetir o PUT inteiro; menos adequada a 10GB e conexões instáveis; a URL pode ser reutilizada até expirar e sobrescrever a mesma chave, então a chave deve ser exclusiva por upload.

### Option C: Upload resumível via protocolo tus com servidor tus separado
O cliente envia blocos resumíveis a um serviço tus que persiste offset e estado; o serviço grava no storage compatível.

- **Pros:** protocolo padronizado de retomada e offset, independente da implementação de UI; retomada após reconexão sem gerenciar ETags no cliente.
- **Cons:** introduz outro serviço e armazenamento de estado; integração adicional para gravar em S3/MinIO; não reaproveita o fluxo S3 multipart já suportado no storage escolhido.

**Recommendation:** **Option A (multipart direto com URL pré-assinada)** — satisfaz a restrição de não transportar o arquivo pela API e permite retomar apenas partes falhas. No início, a API valida o tamanho declarado (positivo e até 10.000.000.000 bytes, interpretação decimal recomendada para “10GB”) antes de criar o rascunho e o multipart. Na conclusão, completa o multipart, faz `HeadObject` e compara o tamanho real com o declarado e o limite antes de enfileirar. A conclusão é idempotente: usa `jobId = videoId`; repetição retorna o estado existente e não cria outro job. A documentação AWS confirma multipart com partes independentes e URLs pré-assinadas sem credenciais do cliente; AWS SDK v3 3.1194.0 é o candidato consultado, não dependência existente. [S3 multipart upload](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html), [AWS SDK for JavaScript v3](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/).

**Decision:** A (multipart direto ao storage com URLs pré-assinadas por parte; validação do tamanho declarado e do objeto concluído; conclusão idempotente com `jobId = videoId`) — decisão do usuário em 2026-12-19.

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

---

## TD-03: Buckets, endpoints assinados e storage local

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** S3-compatível já está decidido. A assinatura SigV4 cobre o host canonicalizado: trocar `minio:9000` por `localhost:9000` depois de assinar invalida a assinatura. Logo, a API precisa assinar usando o endpoint público alcançável pelo browser, enquanto API e worker usam o endpoint interno Compose para operações servidor-servidor. O browser envia `Origin`. A imagem de desenvolvimento escolhida pelo usuário é Bitnami Legacy MinIO `2025.7.23-debian-12-r5`, com digest `sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20`; o usuário informou e o Docker local confirmou que o pull foi bem-sucedido. A imagem é legada e não recebe atualizações, risco aceito para uso apenas local; produção usa S3. RustFS é o fallback caso a imagem deixe de estar disponível.

**Options:**

### Option A: Dois buckets privados; MinIO Bitnami Legacy
Separar `video-originals` e `video-thumbnails`, com chaves `videos/{videoId}/{uploadId}/source` e `videos/{videoId}/thumbnail.jpg`. Fixar `bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20`. O usuário confirmou que `docker pull bitnamilegacy/minio:2025.7.23-debian-12-r5` concluiu com esse digest; o Docker local apresenta o mesmo RepoDigest. API/worker usam `http://minio:9000`; o signer usa `http://localhost:9000` (ou hostname público de produção) desde a criação da assinatura.

- **Pros:** conserva MinIO conforme o enunciado e `software-arch.mermaid`; a imagem foi publicada pela Bitnami e teve pull confirmado; endpoints, assinatura e chaves seguem convenções S3; buckets separam originais de derivados.
- **Cons:** imagem Bitnami Legacy não recebe atualizações nem suporte e pode ser removida do registry. Risco aceito porque o uso é restrito ao desenvolvimento local; produção usa S3.

### Option B: Dois buckets privados; RustFS como alternativa
Usar `rustfs/rustfs:1.1.0` se a imagem Bitnami Legacy MinIO deixar de estar disponível. RustFS oferece API compatível com S3 e segue em desenvolvimento ativo; a compatibilidade exigida deve ser exercitada na versão escolhida.

- **Pros:** alternativa S3-compatível com imagem publicada e projeto ativo; evita depender de uma imagem MinIO legada se esta sair do registry.
- **Cons:** não é MinIO; diferenças S3 podem aparecer em operações menos comuns e exigem validação na integração.

### Option C: Um bucket privado com prefixos, usando RustFS
Usar `videos/originals/{videoId}/{uploadId}/source` e `videos/thumbnails/{videoId}/thumbnail.jpg` no mesmo bucket, com a imagem/tag da Option B.

- **Pros:** menos buckets para criar e configurar; organização por prefixo preserva separação lógica.
- **Cons:** a separação depende de regras por prefixo e não oferece fronteira operacional tão clara quanto buckets distintos.

**Recommendation:** **Option A (MinIO Bitnami Legacy local, dois buckets privados)** — manter MinIO conforme o enunciado e `software-arch.mermaid`, usando `bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20`. O pull foi confirmado pelo usuário e o mesmo RepoDigest consta na imagem local. `MINIO_DEFAULT_BUCKETS=video-originals,video-thumbnails` cria os buckets na inicialização, sem container separado de bootstrap; não definir `MINIO_SKIP_CLIENT=yes`, pois isso desabilita o cliente que cria os buckets. Configurar CORS em desenvolvimento com o comportamento padrão MinIO (origins `*`) é aceito nesta fase. Em produção, usar S3 e aplicar `BucketCORS` nos buckets com origins explícitos. A imagem é legada, sem atualizações ou suporte e pode ser removida; esse risco é aceito apenas para desenvolvimento local, já que produção usa S3. Se a imagem deixar de estar disponível, usar RustFS `rustfs/rustfs:1.1.0`. API e worker usam hostname Compose `minio`; assinaturas para o browser são geradas com o host público desde o início, pois o host faz parte da assinatura SigV4. Manter origens/headers necessários na configuração CORS de produção, incluindo exposição de `ETag` para multipart e headers de Range. Manter dados em volume Docker. Redis usa `redis:8.2.7-alpine` e `maxmemory-policy noeviction`. [Bitnami Legacy MinIO](https://hub.docker.com/r/bitnamilegacy/minio), [Bitnami MinIO bucket initialization scripts](https://github.com/bitnami/containers/blob/8f13e2e46dcdb6b30fcd7e143eaa21ddd9c06818/bitnami/minio/2023/debian-11/rootfs/opt/bitnami/scripts/minio/setup.sh), [Bitnami Legacy tags](https://hub.docker.com/r/bitnamilegacy/minio/tags), [MinIO stale upload cleanup defaults](https://docs.min.io/aistor/administration/object-lifecycle-management/lifecycle-rule-patterns/), [MinIO API configuration defaults](https://github.com/minio/minio/blob/master/internal/config/api/api.go), [RustFS image](https://hub.docker.com/r/rustfs/rustfs/tags), [AWS SigV4 presigned requests](https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html), [S3 CORS](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html).

Para cada ambiente, manter endpoint interno para API/worker `http://minio:9000` localmente e endpoint público de assinatura para browser (por exemplo `http://localhost:9000` em desenvolvimento e hostname HTTPS público em produção). O presigner deve gerar a assinatura já com o host público; não assinar com `minio:9000` e depois trocar por `localhost:9000`, porque host integra a assinatura SigV4. A resposta da API contém a URL já assinada com endpoint público. Em desenvolvimento, aceitar o CORS padrão do MinIO (origins wildcard). Em produção S3, configurar CORS por bucket com `BucketCORS`, origins autorizadas, métodos e headers necessários e exposição de `ETag`, `Accept-Ranges`, `Content-Range` e `Content-Length`. O storage responde a preflight `OPTIONS` conforme essa regra; `OPTIONS` não é valor de `AllowedMethods`. Multipart precisa expor `ETag` para o cliente devolver `PartNumber` + `ETag` na conclusão. [AWS SigV4 presigned requests](https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html), [AWS SDK v3 presigner](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/), [S3 CORS](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html).

**Decision:** A (dois buckets privados no MinIO Bitnami Legacy `2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20`; buckets criados via `MINIO_DEFAULT_BUCKETS`; CORS padrão aceito apenas em desenvolvimento; S3 com `BucketCORS` em produção; RustFS como fallback) — decisão do usuário em 2026-12-19.

**Libraries:** AWS SDK for JavaScript v3 `@aws-sdk/client-s3` 3.1194.0 (candidato; não instalado); Redis `redis:8.2.7-alpine`; storage local `bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20` (pull confirmado pelo usuário); alternativa `rustfs/rustfs:1.1.0`.

**Revisions:**

- 2026-12-20 — Testes de storage rodam contra o MinIO do Compose; não há adapter de filesystem. O guia `testing-guide-nestjs-project` foi atualizado. Rationale: multipart, URLs pré-assinadas, `HeadObject` e Range só são exercitados por um S3 real. Origem: IC-3 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — O endpoint público de assinatura vem de variável de ambiente; nos testes dentro do container ele é sobrescrito para `http://minio:9000` (`localhost:9000` segue como valor de desenvolvimento para o navegador). Os testes não exercitam o valor `localhost`. Rationale: dentro do container `localhost` é o próprio container; o mesmo código de assinatura é usado, sem truque de rede. Origem: IC-5 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Chave do original passa a ser `videos/{videoId}/source` no bucket `video-originals` (substitui `videos/{videoId}/{uploadId}/source`); a thumbnail segue `videos/{videoId}/thumbnail.jpg` em `video-thumbnails`. `{videoId}` é o UUID interno, não o ID curto público. O `UploadId` do S3 fica salvo no banco e não entra na chave. Rationale: o `UploadId` só existe depois de `CreateMultipartUpload`, que já exige a chave, e há um único original por vídeo. Origem: AMB-6 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

---

## TD-04: Código/entrada do worker e processamento FFmpeg

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** O diagrama prevê container separado `Video Worker (FFmpeg)`. Isso não exige outro subprojeto: API e worker podem compartilhar fonte e build NestJS, com entrypoint/command Compose diferentes. Arquivos de 10GB não devem ser armazenados integralmente em memória; FFmpeg/ffprobe podem ler URLs HTTP, mas seek e expiração do URL influenciam o processamento. A biblioteca `fluent-ffmpeg` está deprecated e o repositório foi arquivado em 2025; o runtime atual `node:25.6.0-slim` já fornece `child_process.spawn`. A imagem não instala FFmpeg hoje; adicioná-lo via pacote disponível na distribuição base e registrar a versão resolvida, não fixar FFmpeg 9.1.

**Options:**

### Option A: Mesmo código `nestjs-project`, container/entrypoint worker e download temporário
Compilar um único código backend com `main.ts` para API e entrypoint independente para worker; Compose executa comandos diferentes a partir do mesmo artefato/imagem. O worker usa AWS SDK com endpoint interno do serviço Compose `minio` (`http://minio:9000`) para stream do objeto a arquivo temporário e executa ffprobe/ffmpeg sobre o arquivo.

- **Pros:** um domínio e dependências de aplicação; deploy/configuração versionados juntos; worker e API escalam independentemente; arquivo local permite seek sem URL assinada expirar.
- **Cons:** imagem worker precisa incluir binários FFmpeg e reservar disco suficiente para um arquivo até 10GB mais saída; downloads adicionam I/O de rede e disco.

### Option B: Projeto/subprojeto worker separado
Worker tem package/build/deploy independentes e consome a fila e storage via protocolo, sem compartilhar o runtime do Nest.

- **Pros:** dependências e ciclo de release isolados; pode usar outro runtime ou escalar e atualizar sem rebuild da API.
- **Cons:** duplica contratos de job/configuração S3/DB; amplia superfície de manutenção sem outro runtime ou equipe definidos no escopo.

### Option C: Mesmo código, mas processar diretamente da URL pré-assinada por HTTP Range
Worker fornece a URL ao ffprobe/ffmpeg e esses processos leem o objeto via HTTP, sem criar cópia temporária completa.

- **Pros:** menos armazenamento temporário; permite buscar intervalos, potencialmente reduzindo bytes lidos para metadados e um frame.
- **Cons:** URL assinada precisa continuar válida durante todos os seeks; requer endpoint interno assinável e suporte consistente a Range do S3 local e de produção; diagnóstico/retry fica dependente de falhas de rede durante a execução.

### Option D: Wrapper `fluent-ffmpeg`
O worker usa uma API fluent para formar e controlar subprocessos FFmpeg, em vez de chamar o binário via Node core.

- **Pros:** interface JavaScript encadeável e eventos simplificados para operações comuns.
- **Cons:** upstream declara a biblioteca deprecated, arquivada e incompatível com versões recentes; não recomendada para novo código.

**Recommendation:** **Option A** (mesma codebase com processo/container independente, arquivo temporário e `child_process.spawn`). Use o nome Compose do serviço de storage para buscar o objeto e faça stream para disco, sem bufferizar 10GB. Reservar espaço temporário para um objeto de até 10GB por job concorrente, além das saídas geradas; remover arquivos temporários em bloco de limpeza `finally` tanto após sucesso quanto após falha, inclusive na recuperação de jobs retryáveis. `spawn` aceita argumentos em array, executa assincronamente e permite observar streams/exit code; não use shell interpolation. Para thumbnail, amostrar frames no intervalo de 10% a 90% da duração e escolher um frame representativo via filtro `thumbnail`; se o vídeo for curto demais para essa janela, usar o frame central. Gravar JPEG. Instalar ffmpeg/ffprobe pelo gerenciador de pacotes da imagem base Debian e registrar a versão efetivamente instalada no build (`ffmpeg -version`); não fixar 9.1. [Node.js v25.6.0 child_process](https://r2.nodejs.org/dist/v25.6.0/docs/api/child_process.html), [fluent-ffmpeg deprecation/archive](https://github.com/fluent-ffmpeg/node-fluent-ffmpeg), [ffprobe JSON](https://ffmpeg.org/ffprobe.html), [FFmpeg thumbnail filter](https://ffmpeg.org/ffmpeg-filters.html#thumbnail).

**Decision:** A (mesma codebase NestJS em container/entrypoint separado; download temporário do objeto; `child_process.spawn` para ffprobe/ffmpeg; thumbnail JPEG de frame representativo) — decisão do usuário em 2026-12-19.

**Libraries:** `node:child_process` (Node.js built-in; backend image `node:25.6.0-slim`); FFmpeg/ffprobe via base-image package (exact version not fixed here).

**Revisions:**

- 2026-12-24 — Thumbnail: na janela de 10% a 90%, o ffmpeg decodifica só os quadros-chave (opção de entrada `-skip_frame nokey`), e o filtro `thumbnail` escolhe entre eles. As tentativas do frame central seguem sem a opção. Rationale: decodificar a janela inteira fazia o tempo crescer com a duração (5 a 6 min em um MP4 de 25min52s). Ver "Tarefa separada — Thumbnail de vídeos longos" em `docs/phases/phase-03-videos/progress.md`.

---

## TD-05: Identificador e URL pública única do vídeo

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** O endereço público precisa ser único mesmo quando vídeos têm títulos iguais ou mudam de título. URL baseada apenas em título/slug não garante isso. Não há módulo ou entidade de vídeo existente, então não há identificador prévio a preservar.

**Options:**

### Option A: UUID aleatório como identificador canônico
Cada registro recebe UUID e a rota usa esse identificador (`/videos/{uuid}`). Um índice/constraint único no banco reforça a unicidade; a chave de storage pode derivar do mesmo ID, sem usar o título.

- **Pros:** gera IDs sem coordenação central entre instâncias; não depende do título, nickname ou ordem de criação; formato amplamente suportado em PostgreSQL e TypeScript.
- **Cons:** URL menos legível; expõe um identificador opaco que ainda não constitui autorização.

### Option B: Sequência numérica do banco
O PostgreSQL gera um identificador incremental, usado diretamente na rota.

- **Pros:** simples, compacto e naturalmente único dentro da tabela; implementação alinhada a IDs numéricos relacionais.
- **Cons:** previsível e enumerável; URL depende da sequência daquele banco e não é portátil entre ambientes/datasets.

### Option C: Slug do título mais sufixo
Normalizar título em slug e anexar sufixo aleatório ou sequencial quando houver colisão.

- **Pros:** legível e compartilhável; pode melhorar reconhecimento do conteúdo.
- **Cons:** exige tratar renomeação e colisões; mistura metadado mutável com identidade; URL mais complexa.

**Recommendation:** **Option A (UUID como identidade canônica)** — garante unicidade sem acoplar rota a título e escala entre instâncias sem coordenação; um UUID não substitui checagens de autorização/status. Slug legível pode ser adicionado depois como informação não canônica, se necessário.

**Decision:** A, revisada em 2026-12-20 (UUID como chave interna; a URL pública usa um ID curto de 11 caracteres — ver Revisions) — decisão do usuário em 2026-12-19.

**Revisions:**

- 2026-12-20 — A URL pública passa a usar um ID curto: 11 caracteres base64url gerados com `node:crypto`, com constraint única e nova tentativa em colisão. O UUID continua como chave interna. Nas rotas `/videos/{id}`, `{id}` é o ID curto. Rationale: `docs/project-plan.md` §4 pede URL "curta e única". Origem: IC-2 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

---

## TD-06: Streaming por Range e download

**Scope:** Backend

**Capability:** Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** O contrato backend precisa permitir reprodução sem obter o objeto inteiro e download. Storage S3 oferece GET de byte range, respondendo com 206 e `Content-Range`; encaminhar bytes pela API aumenta seu tráfego e conexões. A fase de visibilidade é posterior: o plano introduz público/unlisted na Fase 04 e detalha na Fase 05 que unlisted só abre pelo link direto e não aparece em listagens. A política de status abaixo foi definida pelo usuário para a Fase 03; a aplicação da visibilidade público/unlisted fica para as fases que a especificam.

**Política de acesso (decisão do usuário):** o dono autenticado do canal pode consultar o registro/metadados em qualquer status (`draft`, `processing`, `ready`, `error`), mas streaming e download só estão disponíveis em `ready`. Qualquer outro usuário, autenticado ou anônimo, só acessa vídeo em `ready`; nos demais status a API retorna 404 sem revelar que o vídeo existe. Download segue as mesmas regras do streaming. Visibilidade público/unlisted é escopo posterior, conforme Fases 04 e 05 do plano.

**Options:**

### Option A: API autoriza e emite URL GET pré-assinada; cliente acessa storage direto
O consumidor solicita uma URL GET à API; a API aplica a política acima e as regras de visibilidade definidas nas fases correspondentes antes de emitir URL curta para o objeto pronto. O consumidor envia Range diretamente ao storage; download usa `Content-Disposition: attachment` e as mesmas verificações de autorização.

- **Pros:** bytes não atravessam nem ocupam sockets/memória da API; S3 suporta Range GET/206; download grande escala no storage.
- **Cons:** URL é bearer até expirar; endpoint de storage e CORS/host precisam ser acessíveis ao navegador; MinIO local deve ser publicado em endereço alcançável fora da rede Docker.

### Option B: API faz proxy do GET e encaminha Range/resposta
O cliente chama uma rota API que valida acesso, solicita ao storage o intervalo correspondente e transmite status e headers ao cliente.

- **Pros:** URL do storage fica oculta; controle e logging centralizados; CORS simplificado no domínio público da API.
- **Cons:** cada byte ocupa conexão e largura de banda da API, contrariando a meta de não afetar performance para conteúdo muito grande; encaminhamento correto de headers/status exige cuidado.

**Recommendation:** **Option A (acesso direto por URL pré-assinada)** — mantém a API no plano de emissão e deixa o tráfego volumoso no storage. GET deve aceitar Range e devolver 206/`Content-Range`; download inclui `Content-Disposition: attachment`. Só emitir URLs de mídia para status `ready`, aplicando a política de proprietário e as regras de visibilidade das fases posteriores; para não-proprietários de vídeos em outros status responder 404. [S3 GetObject Range](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html), [AWS presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), [Plano do projeto](../project-plan.md).

**Decision:** URLs GET pré-assinadas com Range/206 e download direto do storage, sujeitas à política de acesso definida pelo usuário em 2026-12-19: dono autenticado do canal consulta metadados em qualquer status (`draft`, `processing`, `ready`, `error`), mas streaming/download somente em `ready`; demais usuários, autenticados ou anônimos, acessam apenas vídeos `ready`, recebendo 404 nos demais status. Download segue a mesma regra do streaming. Visibilidade público/unlisted fica para as Fases 04/05.

**Libraries:** AWS SDK for JavaScript v3 3.1194.0 (candidato; não instalado).

**Revisions:**

- 2026-12-20 — Autenticação opcional: um novo decorator marca as rotas públicas que distinguem o dono. Sem token a requisição segue anônima; token válido preenche `request.user`; token inválido ou expirado responde 401. `@Public()` mantém o comportamento atual. Rationale: uma rota por recurso, reutilizável nas próximas fases, e o 401 evita que o dono com token expirado receba um 404 confuso. Origem: DG-1 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Campo `failureCode` na resposta do vídeo: só o dono o recebe, e apenas com o vídeo em `error` (valor do catálogo de `failure_code`, TD-07); para os demais usuários o campo não aparece. Rationale: o dono vê a causa e decide entre `reprocess` e um novo vídeo, sem expor a falha a terceiros (que já recebem 404 fora de `ready`). Lacuna L5. Origem: AMB-8 (`validation.md`), a lacuna L5 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Rotas de mídia: `GET /videos/{id}/stream` e `GET /videos/{id}/download` (`{id}` é o ID curto) respondem 200 com `{ url, expiresAt }`, sem redirect; `url` é a URL GET pré-assinada do original (`videos/{videoId}/source`, assinada com o endpoint público de TD-03) e `expiresAt` é ISO 8601. Streaming expira em 6h, porque o player faz várias requisições Range durante a reprodução e todas precisam da URL válida. Download expira em 1h, porque a assinatura só é conferida no início da transferência; a URL assinada leva `ResponseContentDisposition` `attachment`. Política de acesso desta decisão: só `ready` (404 caso contrário, também para o dono), com autenticação opcional (401 para token inválido). Rationale: a API só emite a URL e o tráfego volumoso fica no storage. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Recurso do vídeo: `GET /videos/{id}` responde 200 com `{ id, title, status, failureCode, duration, width, height, videoCodec, audioCodec, container, sizeBytes, createdAt, updatedAt, thumbnailUrl }`. `id` é o ID curto público. `failureCode` só aparece para o dono e só em `error`. Os metadados de AMB-3 (`duration` em segundos, `width`, `height`, `videoCodec`, `audioCodec`, `container`, `sizeBytes`) são `null` até `ready`, e `audioCodec` também é `null` em vídeo sem áudio. `createdAt` e `updatedAt` são ISO 8601. `thumbnailUrl` é a URL GET pré-assinada de `videos/{videoId}/thumbnail.jpg` (`video-thumbnails`, endpoint público de TD-03), `null` fora de `ready`, válida por 1h (a imagem é carregada na renderização e a assinatura só é conferida no início de cada requisição, como no download). A política de acesso de TD-06 vale: o dono vê o recurso em qualquer status e os demais só em `ready` (404 caso contrário). Rationale: um recurso único que o player e a futura interface consomem sem rota extra para a thumbnail. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Nome do arquivo no download: o `ResponseContentDisposition` da URL de `GET /videos/{id}/download` é `attachment; filename="<ascii>.<ext>"; filename*=UTF-8''<utf8-codificado>.<ext>` (RFC 5987, atualizada pela RFC 8187). O nome-base vem de `title`: caracteres inválidos em nome de arquivo (`\ / : * ? " < > |` e caracteres de controle) são removidos, espaços repetidos viram um só, e as pontas são aparadas; se nada sobrar, o nome-base é `video`. `filename*` leva o nome em UTF-8 com percent-encoding (`encodeURIComponent`, mais `' ( ) *`). `filename` é o fallback ASCII: o título é normalizado em NFD, as marcas de acento são removidas e qualquer outro caractere não ASCII vira `_`. A extensão deriva do `container` persistido: `.webm` se o valor do `ffprobe` contiver `webm`, `.mp4` se contiver `mp4` (são os dois formatos aceitos). Com o título limitado a 100 caracteres, o cabeçalho tem tamanho previsível. Rationale: o arquivo baixado leva o nome do vídeo, e títulos com acentos funcionam em clientes com e sem suporte a `filename*`. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Expiração da thumbnail no recurso do vídeo: `GET /videos/{id}` ganha `thumbnailUrlExpiresAt` (ISO 8601; `null` fora de `ready`, como `thumbnailUrl`), com o mesmo instante de expiração da URL (1h). Segue o padrão do `expiresAt` de `stream` e `download`. Rationale: o cliente sabe quando buscar o recurso de novo, sem depender de um erro do storage. Origem: autoverificação do `/plan-resolve 03` (AMB-8, `validation.md`), decisão do usuário via `/plan-resolve 03`.

---

## TD-07: Estados do processamento e falhas

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** Um job pode falhar por indisponibilidade temporária ou por conteúdo inválido. O plano exige processamento automático, mas não determina estados nem política de retry; a API e o worker precisam concordar sobre quando um vídeo está disponível. A fila proposta suporta tentativas e backoff, e o banco deve manter estado de produto e causa útil de falha, sem depender da retenção de eventos da fila.

**Options:**

### Option A: Estados persistidos `draft → processing → ready | error`, retry limitado
O draft é criado ao iniciar upload; após verificação de conclusão passa a `processing`; sucesso de ffprobe + thumbnail grava metadados e muda para `ready`. Falhas transitórias usam tentativas limitadas com backoff exponencial; esgotadas, estado `error` e motivo/código são gravados, com possibilidade de reprocessamento explícito.

- **Pros:** estado visível e persistente independente da fila; diferencia upload incompleto, processamento e disponibilidade; bounded retries evitam loop infinito.
- **Cons:** exige sincronizar transições e tornar job idempotente para que retry não duplique thumbnail nem reverta sucesso.

### Option B: Retry indefinido até sucesso
Manter o vídeo em `processing` e reentregar falhas indefinidamente, sem estado terminal de erro.

- **Pros:** falha temporária prolongada pode se recuperar sem intervenção; reduz necessidade de ferramenta de reprocessamento manual.
- **Cons:** erro permanente de formato pode consumir recursos indefinidamente; usuário e operação não distinguem falha de processamento lento.

### Option C: Uma tentativa, qualquer falha encerra em erro
Qualquer erro da fila muda o vídeo imediatamente para `error`; não há retry automático.

- **Pros:** comportamento simples e previsível; nenhum trabalho repetido.
- **Cons:** erro transitório de storage/rede exige ação manual; risco de falha evitável em uma etapa assíncrona.

**Recommendation:** **Option A (estados persistidos e retry limitado)** — mantém os estados solicitados pelo produto e recupera erros transitórios sem reprocessamento sem fim. Como valor inicial a confirmar na implementação, usar três tentativas totais com backoff exponencial e jitter; classificar mídia inválida como falha permanente se o worker conseguir detectá-la. Registrar código/mensagem sanitizada, preservar detalhe técnico nos logs e permitir reenqueue explícito. O número de tentativas e os tempos são parâmetros recomendados, não requisitos do plano. BullMQ documenta `attempts`, backoff exponencial e idempotência como suporte para retries. [BullMQ retries](https://docs.bullmq.io/guide/retrying-failing-jobs), [BullMQ idempotent jobs](https://docs.bullmq.io/patterns/idempotent-jobs).

**Decision:** A (estados persistidos `draft → processing → ready | error`, retry limitado com backoff e registro sanitizado da falha) — decisão do usuário em 2026-12-19.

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

---

## TD-08: Limpeza de multipart abandonado e rascunhos sem objeto

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** Multipart pode ficar incompleto se o cliente fecha ou perde conexão; o vídeo pré-cadastrado pode permanecer `draft` sem objeto final. Sem limpeza, partes incompletas acumulam custo de storage e drafts órfãos ocupam registros sem possibilidade de processamento. MinIO implementa limpeza periódica nativa de uploads multipart stale por `MINIO_API_STALE_UPLOADS_EXPIRY` (padrão `24h`) e `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL` (padrão `6h`); a ação de lifecycle S3 `AbortIncompleteMultipartUpload` não é suportada pelo servidor MinIO.

**Options:**

### Option A: Apenas abort explícito pela API
Ao cancelar ou detectar falha, a API chama `AbortMultipartUpload`; não há vencimento automático.

- **Pros:** limpeza imediata em cancelamentos conhecidos; controle detalhado no backend.
- **Cons:** não cobre browser fechado, indisponibilidade ou crash antes do abort; drafts abandonados precisam de política própria.

### Option B: Apenas limpeza nativa de multipart pelo MinIO
MinIO remove uploads multipart antigos conforme `MINIO_API_STALE_UPLOADS_EXPIRY` e verifica uploads stale no intervalo definido por `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL`; o draft continua no banco para reconciliação posterior.

- **Pros:** cobre uploads esquecidos mesmo com API indisponível; não exige job de abort ativo para a limpeza local.
- **Cons:** limpeza é periódica, não imediata, e não atualiza o draft no PostgreSQL; são configurações específicas do servidor MinIO e não se aplicam ao storage S3 de produção.

### Option C: Abort explícito + limpeza nativa MinIO + lifecycle S3 em produção
A API chama `AbortMultipartUpload` em cancelamentos conhecidos. Como backstop para clientes que somem ou falhas da API, MinIO local remove uploads stale conforme as configurações nativas (declarar explicitamente `MINIO_API_STALE_UPLOADS_EXPIRY=24h` e `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL=6h`). Em produção, S3 usa regra lifecycle `AbortIncompleteMultipartUpload`. Drafts abandonados permanecem em `draft` nesta fase; expiração após 30 dias é melhoria futura fora do escopo.

- **Pros:** aborta imediatamente cancelamentos conhecidos; MinIO limpa partes stale mesmo após crash/indisponibilidade; S3 aplica lifecycle em produção.
- **Cons:** limpeza nativa MinIO vale apenas para desenvolvimento local; produção depende de configurar e manter lifecycle no S3. O prazo de 24h é configuração inicial, não requisito do plano.

**Recommendation:** **Option C** — combinar abort explícito na API com limpeza nativa do MinIO local (`MINIO_API_STALE_UPLOADS_EXPIRY=24h`, `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL=6h`) e lifecycle `AbortIncompleteMultipartUpload` no S3 de produção. Não configurar essa regra lifecycle no MinIO, pois o servidor não a suporta. Drafts abandonados permanecem `draft`; expiração após 30 dias é melhoria futura fora do escopo desta fase. O valor de 24h é configuração inicial, não requisito do plano. [MinIO cleanup de multipart](https://docs.min.io/aistor/administration/object-lifecycle-management/lifecycle-rule-patterns/), [MinIO defaults e variáveis](https://github.com/minio/minio/blob/master/internal/config/api/api.go), [Bitnami Legacy MinIO](https://hub.docker.com/r/bitnamilegacy/minio).

**Decision:** C (abort explícito pela API + limpeza nativa stale do MinIO local com expiry `24h` e intervalo `6h` + lifecycle `AbortIncompleteMultipartUpload` no S3 de produção; drafts abandonados permanecem `draft`, e expiração após 30 dias fica como melhoria futura fora do escopo) — decisão do usuário em 2026-12-19.

**Revisions:**

- 2026-12-20 — Cancelamento: `DELETE /videos/{id}/upload`, só para o dono e com o vídeo em `draft`, aborta o multipart e remove o draft. Rationale: limpeza imediata, sem rascunho órfão. Origem: AMB-4 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Cancelamento com multipart já expirado: `DELETE /videos/{id}/upload` trata `NoSuchUpload` no abort como sucesso e remove o draft. Sem essa chamada, o vídeo continua `draft`. Rationale: o dono consegue limpar o rascunho mesmo depois da limpeza automática do storage. Origem: AMB-5 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Pré-condição de status do cancelamento: `DELETE /videos/{id}/upload` com o vídeo fora de `draft` responde 409 `INVALID_VIDEO_STATUS` (a exceção definida em TD-02), depois da checagem de dono (404 para os demais). Rationale: define o erro que a Revision de cancelamento deixava implícito e alinha as quatro rotas de upload. Origem: AMB-7 (`validation.md`), decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Sucesso do cancelamento: `DELETE /videos/{id}/upload` responde 204 sem corpo. Rationale: remoção sem recurso a devolver. Lacuna L4. Origem: AMB-8 (`validation.md`), a lacuna L4 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Limitação conhecida, fora do escopo da Fase 03: um vídeo em `error` não tem rota de remoção, pois `DELETE /videos/{id}/upload` só aceita `draft`. O dono de uma falha permanente cria um novo vídeo, e o registro em `error` permanece. `docs/project-plan.md` não atribui a exclusão de vídeos a nenhuma fase: a Fase 04 trata de edição, visibilidade, rascunho → publicação e painel, e as Fases 05 a 07 não a citam. Fica registrada como pendência de planejamento, sem fase definida. Rationale: não criar rota de exclusão sem decisão de produto. Origem: AMB-8 (`validation.md`), lacuna L6 da autoverificação do `/plan-resolve 03`, decisão do usuário via `/plan-resolve 03`.
- 2026-12-20 — Cancelamento de draft sem multipart, mas com o objeto presente: `DELETE /videos/{id}/upload` apaga também o objeto `videos/{videoId}/source` (`DeleteObject` no bucket `video-originals`) antes de remover o draft, e segue respondendo 204. A chamada é idempotente, então o objeto ausente não é erro. Rationale: sem objeto órfão no storage, coerente com a divergência de tamanho em TD-02, que também apaga o objeto. Origem: AMB-9 (`validation.md`), decisão do usuário via `/plan-resolve 03`.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Tecnologia da fila | BullMQ + Redis | A (BullMQ + Redis; `noeviction`) |
| TD-02 | Backend | Upload grande e rascunho | Multipart direto; validação de tamanho e conclusão idempotente | A (multipart direto; validação de tamanho; `jobId = videoId`) |
| TD-03 | Backend | Buckets, endpoints, CORS e storage local | Bitnami Legacy MinIO com digest fixo; `MINIO_DEFAULT_BUCKETS`; CORS permissivo local | A (Bitnami Legacy MinIO com tag/digest; dois buckets; RustFS fallback) |
| TD-04 | Backend | Worker e processamento de mídia | Container independente com ffprobe + ffmpeg | A (mesma codebase; entrypoint de worker; disco temporário; `spawn`) |
| TD-05 | Backend | URL única por vídeo | UUID como identidade interna; ID curto público de 11 caracteres (revisado) | A, revisada (UUID como chave interna; ID curto de 11 caracteres na URL pública) |
| TD-06 | Backend | Streaming e download | URL GET pré-assinada com Range/206 | Política do usuário (proprietário/status; download igual ao streaming) |
| TD-07 | Backend | Status e falhas | `draft → processing → ready | error`, retry limitado | A (estados persistidos; retries limitados) |
| TD-08 | Backend | Limpeza de multipart/draft abandonado | Abort explícito + limpeza stale nativa MinIO + lifecycle no S3 produção | C (abort explícito + MinIO stale cleanup + S3 lifecycle; draft fica `draft`) |

## Open Questions

- Remoção de vídeo em `error` (limitação registrada em TD-08): não há rota de remoção, pois `DELETE /videos/{id}/upload` só aceita `draft`, e `docs/project-plan.md` não atribui a exclusão de vídeos a nenhuma fase. Pendência de planejamento, sem fase definida, fora do escopo da Fase 03.

A expiração de drafts abandonados após 30 dias fica anotada como melhoria futura fora do escopo desta fase.


