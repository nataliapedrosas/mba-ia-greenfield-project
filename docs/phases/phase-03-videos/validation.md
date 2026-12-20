---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 1
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-20T19:36:31-04:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T19:35:16-04:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-20T19:36:24-04:00"
  docs/project-plan.md: "2026-12-17T08:36:51-04:00"
issues:
  - id: AMB-8
    status: open
    summary: "Reprocess recusado (falha permanente / objeto ausente) sem status nem código"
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
    status: resolved
    summary: "Código de erro `upload_expired` em minúsculas; o código existente usa UPPER_SNAKE_CASE"
    resolved_by: "phase-03-videos/TD-02"
  - id: AMB-7
    status: resolved
    summary: "part-urls e parts sem pré-condição de status; ListParts em upload concluído vira 410"
    resolved_by: "phase-03-videos/TD-02, phase-03-videos/TD-07, phase-03-videos/TD-08"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-8** — `POST /videos/{id}/reprocess` (TD-07, Revision "Gatilho do reenqueue") "só para o dono, com o vídeo em `error` e o objeto presente; falhas permanentes (mídia inválida, divergência de tamanho) são recusadas". A Revision seguinte, "Erros de `POST /videos/{id}/reprocess`" (criada pela resolução de AMB-7), define só dois erros: 409 `INVALID_VIDEO_STATUS` (vídeo fora de `error`) e 409 `VIDEO_JOB_LOCKED` (job travado). Nenhuma Revision define o status HTTP nem o código de erro quando o vídeo está em `error` mas a falha é permanente (formato inválido, divergência de tamanho; neste último caso o objeto já foi apagado por TD-02) ou quando o objeto não está presente. Um E2E não consegue afirmar a resposta, e a divergência de tamanho deixa a condição "objeto presente" e a recusa por falha permanente sobrepostas sem ordem de checagem. Explicit choice: definir em uma Revision de TD-07 o status e o código dessa recusa (nova `DomainException` ou reuso de uma existente), a ordem das checagens (dono 404, status 409, falha permanente/objeto ausente) e como a falha permanente é distinguida da transitória (código de falha persistido), e então rodar `/plan-resolve 03`.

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

_Rodada 4 (2026-12-20): as 15 pendências abaixo foram reverificadas contra `context.md`, `docs/decisions/technical-decisions-phase-03-videos.md`, `library-refs.md`, `docs/project-plan.md` e o código de `nestjs-project/`; todas seguem resolvidas. Pontos conferidos no código: `DomainException`/`DomainExceptionFilter` usam `errorCode` UPPER_SNAKE_CASE no campo `error` (IC-7, AMB-7); `JwtAuthGuard` e `ThrottlerGuard` são `APP_GUARD` no `AuthModule` e `@Public()` é `SetMetadata(IS_PUBLIC_KEY)` (IC-1, DG-1); `docs/project-plan.md` linha 167 pede "URL curta e única" (IC-2); `src/videos`, BullMQ e AWS SDK ainda não existem, coerente com "candidatos; não instalados". Os checks 1 a 7 sobre o `context.md` atual geraram uma pendência nova: AMB-8, criada pela resolução de AMB-7. O Check 8 não se aplica (uma única slice)._

- **IC-7** — Código de erro `upload_expired` em minúsculas; o código existente usa UPPER_SNAKE_CASE. resolved_by: phase-03-videos/TD-02 (Revisions): código `UPLOAD_EXPIRED`. Reverificada na rodada 4.
- **AMB-7** — part-urls e parts sem pré-condição de status; ListParts em upload concluído vira 410. resolved_by: phase-03-videos/TD-02, phase-03-videos/TD-07, phase-03-videos/TD-08 (Revisions): 409 `INVALID_VIDEO_STATUS` fora de `draft` (parts, part-urls, DELETE) e fora de `error` (reprocess); 409 `VIDEO_JOB_LOCKED` no reprocess com o job travado. Reverificada na rodada 4; a lacuna restante do reprocess está em AMB-8.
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
