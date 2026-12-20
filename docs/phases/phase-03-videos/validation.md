---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 9
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T16:50:23-04:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T12:41:45-04:00"
issues:
  - id: IC-1
    status: open
    summary: "Rate limit não é restrito ao AuthModule: ThrottlerGuard é global no código"
  - id: IC-2
    status: open
    summary: "Plano pede URL curta; TD-05 adota UUID canônico"
  - id: IC-3
    status: open
    summary: "Guia de testes usa storage em filesystem local; TDs exigem S3/MinIO"
  - id: IC-4
    status: open
    summary: "jobId = videoId (TD-02) pode anular o reenqueue explícito (TD-07)"
  - id: AMB-1
    status: open
    summary: "Contrato de retomada do upload multipart não definido"
  - id: AMB-2
    status: open
    summary: "Formatos de vídeo aceitos não definidos"
  - id: AMB-3
    status: open
    summary: "Metadados a extrair além da duração não definidos"
  - id: AMB-4
    status: open
    summary: "Fluxos de falha do upload e reprocessamento sem gatilho definido"
  - id: DG-1
    status: open
    summary: "Não há autenticação opcional para rotas públicas que distinguem o dono"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `context.md` → `## Inherited Conventions` afirma que o rate limiting "is scoped to `AuthModule` only" e que "non-auth endpoints are not throttled" (origem: `phase-02-auth.md`, SI-02.13). No código, `nestjs-project/src/auth/auth.module.ts` registra `ThrottlerGuard` como `APP_GUARD`, e a documentação do NestJS diz que um guard registrado assim é global, seja qual for o módulo. Só `AppController` usa `@SkipThrottle()`. Assim, os endpoints de vídeo herdariam o limite de 10 requisições por 60s. Verificado por leitura do código e da documentação, sem teste em execução. Explicit choice: (a) isentar ou ajustar o limite nos endpoints de vídeo (`@SkipThrottle()` / `@Throttle()`), com TD próprio; (b) aceitar o limite nos endpoints de vídeo. Nos dois casos, corrigir a convenção herdada.
- **IC-2** — `docs/project-plan.md` (§4, Pontos de Atenção): "cada vídeo precisa de uma URL **curta** e única". TD-05 decidiu UUID canônico (`/videos/{uuid}`), e o próprio TD registra "URL menos legível" sem tratar o requisito de ser curta. O `## Scope` do `context.md` cita só o bullet da Fase 03 ("URL única"). Explicit choice: (a) Revision em TD-05 registrando que UUID atende e que "curta" é dispensado; (b) trocar por identificador curto aleatório com constraint única.
- **IC-3** — `testing-guide-nestjs-project/references/external-systems.md` define "Local filesystem storage in development and tests". TD-02, TD-03 e TD-06 exigem multipart com URLs pré-assinadas, `HeadObject` e GET com Range, que um adapter de filesystem não exercita. A linha de `## Testing Requirements` ("real capture service (Mailpit) or local adapter") permite essa leitura. Explicit choice: (a) testar o storage contra o MinIO do Compose e atualizar o guia; (b) manter o adapter local e definir onde o contrato S3 é testado.
- **IC-4** — TD-02 fixa `jobId = videoId` ("repetição retorna o estado existente e não cria outro job"). TD-07 pede "permitir reenqueue explícito". No BullMQ, `Queue.add` com um `jobId` que ainda existe na fila (inclusive concluído ou com falha) não cria nem reexecuta o job. Explicit choice: (a) reprocessar com `job.retry()`, tratando o caso de o job já ter sido removido; (b) remover o job antes de adicionar de novo; (c) usar um `jobId` por tentativa de processamento.

### Ambiguities

- **AMB-1** — `docs/project-plan.md` (§4) exige que o upload "permita retomar em caso de falha de conexão". TD-02 usa "URLs curtas por parte" e permite retomar partes, mas não define o tamanho da parte, a validade das URLs, como reemitir URLs expiradas nem como o cliente descobre as partes já enviadas. Explicit choice: fixar esses parâmetros e endpoints em uma Revision de TD-02.
- **AMB-2** — Nenhum TD define os formatos ou tipos MIME aceitos. TD-07 fala em "classificar mídia inválida" sem critério. Como nenhum TD prevê transcodificação, o arquivo original é o que será reproduzido via streaming. Explicit choice: definir a allowlist de containers/codecs e em que ponto ela é validada (início do upload, worker ou ambos).
- **AMB-3** — A capability diz "extração de duração e metadados" e TD-07 diz "grava metadados", sem listar os campos. Isso impede definir as colunas da entidade de vídeo e o contrato de resposta. Explicit choice: listar os campos além da duração (por exemplo, resolução, codec, tamanho), ou restringir a "duração".
- **AMB-4** — Três fluxos aparecem nos TDs sem comportamento definido: (a) divergência de tamanho no `HeadObject` da conclusão (TD-02): qual o status do vídeo e o destino do objeto; (b) "abort explícito" em "cancelamentos conhecidos" (TD-08): não há endpoint nem evento de cancelamento definido; (c) "reenqueue explícito" (TD-07): quem dispara (endpoint do dono, comando operacional ou nada nesta fase). Explicit choice: definir cada um nos TDs correspondentes ou declarar fora do escopo.

### Missing Decisions

_None._

### Dependency Gaps

- **DG-1** — A política de TD-06 exige que anônimos vejam vídeos `ready` e que o dono autenticado consulte metadados em qualquer status. No código herdado da Fase 02, `JwtAuthGuard` retorna antes de ler o token em rotas `@Public()`, então `request.user` nunca é preenchido nelas, e nenhuma fase entregou autenticação opcional. Explicit choice: (a) adicionar autenticação opcional nesta fase; (b) separar rotas do dono (autenticadas) das rotas públicas.

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
