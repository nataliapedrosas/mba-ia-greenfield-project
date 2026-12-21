# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 1/16 completed

### SI-03.1 — Dependencies e Configuration Namespaces
- **Status:** completed
- **Tests:** 7/7 passing (env.validation.integration-spec.ts); suíte completa 147/147 (npm test) e 52/52 (npm run test:e2e); tsc e lint sem erro
- **Observations:**
  - Desvio do plano: `overrides` em `package.json` (`typeorm.ioredis` → `$ioredis`). O `typeorm` 0.3.x declara `ioredis@^5` como peer opcional e o plano pede `ioredis` 6.1.1; o projeto não usa o cache Redis do TypeORM.
  - Ajuste de falha preexistente, não relacionada ao SI: o `beforeAll` de `openapi-export.integration-spec.ts` estourava o timeout fixo de 30s (também no HEAD anterior ao SI). Passou para 60s, o mesmo valor da correção de `feature/fix-test-timeouts`; a lógica do teste não mudou. Commit separado.
  - `STORAGE_ACCESS_KEY` e `STORAGE_SECRET_KEY` são obrigatórias: cada ambiente precisa acrescentá-las ao `.env` (ver `.env.example`).
  - `npm install` reportou 106 vulnerabilidades (4 críticas), sem comparação com o estado anterior; `npm audit fix` não foi executado.

### SI-03.2 — Infra: Redis, MinIO, Worker e FFmpeg no Docker
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.3 — Video Entity e Migration
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.4 — Storage Module
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.5 — Queue e Producer
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.6 — Início do Upload e Pré-cadastro do Rascunho
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.7 — Retomada do Upload
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.8 — Conclusão do Upload
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.9 — Cancelamento do Upload
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.10 — Media Processing Service
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.11 — Video Worker
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.12 — Reprocessamento
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.13 — Autenticação Opcional
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.14 — Recurso do Vídeo
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.15 — Streaming e Download
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.16 — OpenAPI, Fluxo Completo e Documentação
- **Status:** pending
- **Tests:** —
- **Observations:** none
