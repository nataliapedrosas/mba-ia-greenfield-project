---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 2
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-20T13:04:12-04:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T13:04:12-04:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-20T13:04:12-04:00"
  docs/project-plan.md: "2026-12-17T08:36:51-04:00"
issues:
  - id: IC-6
    status: resolved
    summary: "TD-07: worker remove o job no reenqueue, mas o gatilho é a API"
    resolved_by: "phase-03-videos/TD-07"
  - id: AMB-5
    status: resolved
    summary: "Retomada e cancelamento após o multipart expirar não definidos"
    resolved_by: "phase-03-videos/TD-02, phase-03-videos/TD-08"
  - id: AMB-6
    status: resolved
    summary: "{uploadId} da chave do objeto não é conhecido antes de criar o multipart"
    resolved_by: "phase-03-videos/TD-03"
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
  - id: IC-7
    status: open
    summary: "Código de erro `upload_expired` em minúsculas; o código existente usa UPPER_SNAKE_CASE"
  - id: AMB-7
    status: open
    summary: "part-urls e parts sem pré-condição de status; ListParts em upload concluído vira 410"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-7** — TD-02 (Revisions, 2026-12-20, AMB-5) define a resposta 410 com código `upload_expired`, em minúsculas. O código existente emite `DomainException` com códigos em UPPER_SNAKE_CASE (`EMAIL_ALREADY_EXISTS`, `INVALID_CREDENTIALS`, `EMAIL_NOT_CONFIRMED`, `INVALID_TOKEN`, `TOKEN_EXPIRED` em `nestjs-project/src/common/exceptions/domain.exception.ts`), e o `DomainExceptionFilter` os devolve no campo `error` (`{ statusCode, error, message }`, phase-02-auth/TD-07). Explicit choice: (a) ajustar o código para `UPLOAD_EXPIRED` via `/plan-resolve` (Append revision em TD-02); (b) manter minúsculas e registrar em TD-02 por que a Fase 03 diverge do padrão.

### Ambiguities

- **AMB-7** — TD-02 (Revisions, AMB-1/AMB-5) define `POST /videos/{id}/upload/part-urls` e `GET /videos/{id}/upload/parts` só para o dono e agora consultando `ListParts`. Quando o multipart não existe mais, a resposta é 410 `upload_expired` e "o vídeo continua `draft`". Não há pré-condição de status para essas rotas, ao contrário de `DELETE /videos/{id}/upload` (só `draft`) e `POST /videos/{id}/reprocess` (só `error`). Com o vídeo já concluído (`processing`, `ready` ou `error`), o multipart também não existe: `ListParts` falharia com `NoSuchUpload` e a API responderia 410 `upload_expired`, um erro que não corresponde ao estado do vídeo. Explicit choice: definir o comportamento dessas duas rotas para vídeo fora de `draft` (por exemplo, o mesmo 404/409 de outra rota, ou devolver o estado existente) em uma Revision de TD-02.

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

_Rodada 3 (2026-12-20): as 13 pendências abaixo foram reverificadas contra `context.md`, o decisions doc, `library-refs.md`, `docs/project-plan.md` e o código de `nestjs-project/`; todas seguem resolvidas. As pendências novas desta rodada são IC-7 e AMB-7, acima._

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
- **IC-6** — TD-07: worker remove o job no reenqueue, mas o gatilho é a API. resolved_by: phase-03-videos/TD-07 (Revisions).
- **AMB-5** — Retomada e cancelamento após o multipart expirar não definidos. resolved_by: phase-03-videos/TD-02, phase-03-videos/TD-08 (Revisions).
- **AMB-6** — {uploadId} da chave do objeto não é conhecido antes de criar o multipart. resolved_by: phase-03-videos/TD-03 (Revisions).
