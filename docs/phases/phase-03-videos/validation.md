---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 3
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-20T12:43:54-04:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T12:42:52-04:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-20T12:43:28-04:00"
  docs/project-plan.md: "2026-12-17T08:36:51-04:00"
issues:
  - id: IC-6
    status: open
    summary: "TD-07: worker remove o job no reenqueue, mas o gatilho é a API"
  - id: AMB-5
    status: open
    summary: "Retomada e cancelamento após o multipart expirar não definidos"
  - id: AMB-6
    status: open
    summary: "{uploadId} da chave do objeto não é conhecido antes de criar o multipart"
  - id: IC-1
    status: resolved
    summary: "Rate limit não é restrito ao AuthModule: ThrottlerGuard é global no código"
    resolved_by: "phase-03-videos/TD-02"
  - id: IC-2
    status: resolved
    summary: "Plano pede URL curta; TD-05 adota UUID canônico"
    resolved_by: "phase-03-videos/TD-05"
  - id: IC-3
    status: resolved
    summary: "Guia de testes usa storage em filesystem local; TDs exigem S3/MinIO"
    resolved_by: "phase-03-videos/TD-03"
  - id: IC-4
    status: resolved
    summary: "jobId = videoId (TD-02) pode anular o reenqueue explícito (TD-07)"
    resolved_by: "phase-03-videos/TD-07"
  - id: IC-5
    status: resolved
    summary: "URLs pré-assinadas com localhost:9000 não funcionam nos testes dentro do container"
    resolved_by: "phase-03-videos/TD-03"
  - id: AMB-1
    status: resolved
    summary: "Contrato de retomada do upload multipart não definido"
    resolved_by: "phase-03-videos/TD-02"
  - id: AMB-2
    status: resolved
    summary: "Formatos de vídeo aceitos não definidos"
    resolved_by: "phase-03-videos/TD-07"
  - id: AMB-3
    status: resolved
    summary: "Metadados a extrair além da duração não definidos"
    resolved_by: "phase-03-videos/TD-07"
  - id: AMB-4
    status: resolved
    summary: "Fluxos de falha do upload e reprocessamento sem gatilho definido"
    resolved_by: "phase-03-videos/TD-02, phase-03-videos/TD-07, phase-03-videos/TD-08"
  - id: DG-1
    status: resolved
    summary: "Não há autenticação opcional para rotas públicas que distinguem o dono"
    resolved_by: "phase-03-videos/TD-06"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-6** — A Revision de TD-07 sobre o reenqueue diz que "o worker remove o job anterior, se existir (`job.remove()`), e a API/fila adiciona de novo com o mesmo `jobId = videoId`". A Revision seguinte define o gatilho como `POST /videos/{id}/reprocess`, um endpoint da API, e não há no contexto nenhum caminho pelo qual o worker saiba do pedido. O `library-refs.md` (bullmq, "Reprocess") mostra `getJob` + `remove` + `add` como uma sequência única. Escolha explícita: (a) a API remove o job anterior e adiciona o novo no próprio endpoint; (b) manter a remoção no worker e definir quando e como ela acontece antes do `add`.

### Ambiguities

- **AMB-5** — TD-08 faz o MinIO (24h) e o S3 (lifecycle) abortarem multiparts parados, e o draft continua `draft`. As Revisions de TD-02 (`POST /videos/{id}/upload/part-urls`, `GET /videos/{id}/upload/parts`, conclusão) e de TD-08 (`DELETE /videos/{id}/upload`) não dizem o que a API faz quando o multipart desse draft já não existe no storage. Escolha explícita: definir a resposta de cada rota nesse caso, se o `DELETE` ainda remove o draft, e como o dono recomeça.
- **AMB-6** — TD-03 (Option A, decidida) usa a chave `videos/{videoId}/{uploadId}/source`. No S3, o `UploadId` só é devolvido por `CreateMultipartUpload`, que já exige a chave. Não está definido o que é `{uploadId}` nessa chave, e o `context.md` não carrega o formato das chaves para o `/plan-build`. Pendência anterior às resoluções, não apontada na primeira rodada. Escolha explícita: (a) `{uploadId}` é um identificador gerado pela aplicação, distinto do `UploadId` do S3; (b) retirar o segmento da chave. Registrar o formato escolhido no `context.md`.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **IC-1** — Rate limit não é restrito ao AuthModule: ThrottlerGuard é global no código. resolved_by: phase-03-videos/TD-02 (Revisions).
- **IC-2** — Plano pede URL curta; TD-05 adota UUID canônico. resolved_by: phase-03-videos/TD-05 (Revisions).
- **IC-3** — Guia de testes usa storage em filesystem local; TDs exigem S3/MinIO. resolved_by: phase-03-videos/TD-03 (Revisions).
- **IC-4** — jobId = videoId (TD-02) pode anular o reenqueue explícito (TD-07). resolved_by: phase-03-videos/TD-07 (Revisions).
- **IC-5** — URLs pré-assinadas com localhost:9000 não funcionam nos testes dentro do container. resolved_by: phase-03-videos/TD-03 (Revisions). Pendência adicionada pelo usuário no `/plan-resolve 03`.
- **AMB-1** — Contrato de retomada do upload multipart não definido. resolved_by: phase-03-videos/TD-02 (Revisions).
- **AMB-2** — Formatos de vídeo aceitos não definidos. resolved_by: phase-03-videos/TD-07 (Revisions).
- **AMB-3** — Metadados a extrair além da duração não definidos. resolved_by: phase-03-videos/TD-07 (Revisions).
- **AMB-4** — Fluxos de falha do upload e reprocessamento sem gatilho definido. resolved_by: phase-03-videos/TD-02, phase-03-videos/TD-07, phase-03-videos/TD-08 (Revisions).
- **DG-1** — Não há autenticação opcional para rotas públicas que distinguem o dono. resolved_by: phase-03-videos/TD-06 (Revisions).
