---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-20T20:59:25-04:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T20:55:38-04:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-20T20:30:15-04:00"
  docs/project-plan.md: "2026-12-17T08:36:51-04:00"
issues:
  - id: IC-8
    status: resolved
    summary: "Decisions Index: linha de TD-05 truncada no meio da palavra (`nod`)"
    resolved_by: "phase-03-videos/TD-05"
  - id: AMB-9
    status: resolved
    summary: "DELETE de draft com objeto já completo no storage não define o destino do objeto"
    resolved_by: "phase-03-videos/TD-08"
  - id: AMB-8
    status: resolved
    summary: "Reprocess recusado (falha permanente / objeto ausente) sem status nem código"
    resolved_by: "phase-03-videos/TD-02, phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-08"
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

_None._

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

_Resolução (2026-12-20, `/plan-resolve 03`): as 2 pendências da rodada 5 foram resolvidas e o status continua `dirty` até o próximo `/plan-resolve`/`/plan-validate` reverificar. Autoverificação: (1) IC-8: a linha "Last revision" de TD-05 do Decisions Index agora traz o resumo completo da Revision (ID curto de 11 caracteres base64url, `node:crypto`, constraint única e nova tentativa em colisão); as outras sete linhas "Last revision" foram conferidas e terminam em frase completa; nenhum TD mudou. (2) AMB-9: nova Revision em TD-08 (decisions doc e espelho no `context.md`): `DELETE /videos/{id}/upload` apaga também `videos/{videoId}/source` (`DeleteObject`, idempotente) antes de remover o draft, mantendo 204; sem conflito com as Revisions de AMB-4, AMB-5, AMB-7 e AMB-8 (ordem dono 404 → status 409 → abort com `NoSuchUpload` como sucesso → `DeleteObject` → remoção do draft), e coerente com a divergência de tamanho de TD-02. A linha "Last revision" de TD-08 no índice foi atualizada. (3) A limitação do vídeo em `error` sem rota de remoção, já em TD-08, entrou na seção Open Questions do decisions doc. (4) `sources_mtime` de `context.md` e deste arquivo sincronizados com os arquivos; `library-refs.md` já lista `DeleteObject`, sem mudança._

- **IC-8** — Decisions Index: linha de TD-05 truncada no meio da palavra (`nod`). resolved_by: phase-03-videos/TD-05 (resumo da Revision no índice do `context.md`; nenhum TD alterado). Resolvida no `/plan-resolve 03` (rodada 5).
- **AMB-9** — DELETE de draft com objeto já completo no storage não define o destino do objeto. resolved_by: phase-03-videos/TD-08 (Revision): `DeleteObject` em `videos/{videoId}/source` antes de remover o draft, 204 mantido; rationale "sem objeto órfão no storage". Resolvida no `/plan-resolve 03` (rodada 5).

_Rodada 5 (2026-12-20): as 16 pendências resolvidas (IC-1 a IC-7, AMB-1 a AMB-8, DG-1) foram reverificadas contra `context.md`, `docs/decisions/technical-decisions-phase-03-videos.md`, `library-refs.md`, `docs/project-plan.md` e o código de `nestjs-project/`; todas seguem resolvidas e coerentes entre si. Preflight: `sources_mtime` de `context.md` confere com os arquivos (decisions doc e `library-refs.md` 20:30:15; `project-plan.md` e os docs herdados 2026-12-17; guia de testes 11:56:26); não há `docs/rules/plan-validate/`; fase com uma única slice, então o Check 8 não se aplica. Pontos conferidos: (1) coerência entre as Revisions de TD-02, TD-06, TD-07 e TD-08 nas rotas, corpos, status e códigos de erro: `INVALID_VIDEO_STATUS` (409) nas quatro rotas de status (`part-urls`, `parts`, `DELETE`, `reprocess`), `VIDEO_JOB_LOCKED` (409), `VIDEO_NOT_REPROCESSABLE` (422), `UPLOAD_SIZE_MISMATCH` (422), `INVALID_UPLOAD_PARTS` (422), `UPLOAD_EXPIRED` (410, UPPER_SNAKE_CASE; o `upload_expired` que resta no texto é a Revision que a seguinte declara substituída); ordens de checagem iguais em TD-02 e TD-07; catálogo de `failure_code` (3 permanentes, 1 transitório) consistente com a recusa do reprocess e com o `failureCode` do recurso; título de 100 caracteres (a Revision de 50 está declarada substituída) e `varchar(100)`; 96 partes = `ceil(10.000.000.000 / 104.857.600)`; (2) código: `DomainException(errorCode, httpStatus, message)` e `DomainExceptionFilter` devolvem o código no campo `error`; `JwtAuthGuard` e `ThrottlerGuard` são `APP_GUARD` no `AuthModule` (`auth.module.ts:35`), só `AppController` usa `@SkipThrottle()`; `@Public()` é `SetMetadata(IS_PUBLIC_KEY)`; o `ValidationPipe` global de `main.ts` tem `whitelist`, `forbidNonWhitelisted` e `transform`; `name`/`nickname` do canal são `varchar(50)` e `@MaxLength(128)` só vale para senha; `compose.yaml` tem só `nestjs-api`, `db` e `mailpit`, e `src/videos` não existe, coerente com "candidatos; não instalados"; Dockerfile em `node:25.6.0-slim`; (3) versões: `npm view` confirma `bullmq` 6.9.0, `ioredis` 6.1.1, `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` 3.1194.0, e o peer de `@nestjs/bullmq` 11.0.5 aceita `bullmq` ^6 e Nest 10/11; (4) o guia `testing-guide-nestjs-project` já usa MinIO real e não tem adaptador de filesystem (IC-3); (5) `docs/project-plan.md` §4 pede "URL curta e única" (IC-2). Itens "a confirmar na implementação" (nomes dos erros do S3 e assinatura do `@Throttle()`) não foram tratados como pendência. Os checks sobre o `context.md` atual geraram 2 pendências novas: IC-8 e AMB-9 (abertas acima). Observação, sem pendência: a limitação do vídeo em `error` sem rota de remoção está registrada em TD-08 como "pendência de planejamento, sem fase definida" e como fora de escopo em `## Scope`, e a seção Open Questions do decisions doc lista só a expiração de drafts; é limitação aceita pelo usuário, não questão em aberto. O status é `dirty` até as duas pendências serem resolvidas._

_Rodada 4 (2026-12-20): as 15 pendências abaixo foram reverificadas contra `context.md`, `docs/decisions/technical-decisions-phase-03-videos.md`, `library-refs.md`, `docs/project-plan.md` e o código de `nestjs-project/`; todas seguem resolvidas. Pontos conferidos no código: `DomainException`/`DomainExceptionFilter` usam `errorCode` UPPER_SNAKE_CASE no campo `error` (IC-7, AMB-7); `JwtAuthGuard` e `ThrottlerGuard` são `APP_GUARD` no `AuthModule` e `@Public()` é `SetMetadata(IS_PUBLIC_KEY)` (IC-1, DG-1); `docs/project-plan.md` linha 167 pede "URL curta e única" (IC-2); `src/videos`, BullMQ e AWS SDK ainda não existem, coerente com "candidatos; não instalados". Os checks 1 a 7 sobre o `context.md` atual geraram uma pendência nova: AMB-8, criada pela resolução de AMB-7. O Check 8 não se aplica (uma única slice). AMB-8 foi resolvida depois pelo `/plan-resolve 03` e está listada abaixo. O status continua `dirty` até o próximo `/plan-validate`._

- **AMB-8** — Reprocess recusado (falha permanente / objeto ausente) sem status nem código. resolved_by: phase-03-videos/TD-02, phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-08 (Revisions): 422 `VIDEO_NOT_REPROCESSABLE` (`VideoNotReprocessableException`) para `failure_code` permanente e objeto ausente, na ordem dono 404 → status 409 → permanente 422 → objeto ausente 422 → job travado 409; catálogo de `failure_code` em TD-07; lacunas da autoverificação resolvidas junto: `UPLOAD_SIZE_MISMATCH` 422 (L1), contratos 201/202 de `POST /videos` e `/upload/complete` (L2), 400 pelo `ValidationPipe` no início (L3), 202 no reprocess e 204 no cancelamento (L4), `failureCode` só para o dono (L5), vídeo em `error` sem rota de remoção como limitação conhecida (L6). Resolvida no `/plan-resolve 03` (rodada 4). Reverificada na rodada 5.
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
